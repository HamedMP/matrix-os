import { renewStaleHermesObservation, projectHermesObservationForRenewal, type NativeObservationReadScope } from "./hermes-observation-renewal.js";
import { projectOpenClawNativeCatalog } from "./openclaw-native-catalog.js";
import { AiNativeHarnessCatalogSchema, ProviderAccessSourceSchema, type AiProviderSnapshotV3 } from "@matrix-os/contracts";
import type { GenericHarnessModelCatalog, GenericHarnessModelCatalogReader } from "./generic-harness-model-catalog.js";
import type { AgentRuntimeSource } from "../agent-config/service.js";

type Catalog = NonNullable<AiProviderSnapshotV3["nativeHarnessCatalog"]>;
const unknownObservation = { state: "unknown" as const, checkedAt: null, staleAfter: null };
function canonicalCatalog(catalog: GenericHarnessModelCatalog): Catalog {
  const profiles: Catalog["profiles"] = [];
  const failures: Catalog["failures"] = [];
  for (const harness of ["pi", "opencode"] as const) {
    if (catalog.failures.includes(harness)) { failures.push(harness); continue; }
    const result = AiNativeHarnessCatalogSchema.safeParse({ profiles: catalog.accessSources
      .filter((source) => source.kind === "harness_profile" && source.harness === harness).map((source) => ({
        harness, providerId: source.providerId,
        providerDisplayName: catalog.providers.find((provider) => provider.id === source.providerId)?.displayName,
        models: (catalog.providers.find((provider) => provider.id === source.providerId)?.models ?? [])
          .filter((model) => source.eligibleModelIds.includes(model.id)),
        defaultModelId: source.eligibleModelIds.includes(catalog.nativeDefaults?.[harness] ?? "")
          ? catalog.nativeDefaults?.[harness] ?? null : null,
        localObservation: source.localObservation ?? unknownObservation,
      })), failures: [] });
    if (result.success) profiles.push(...result.data.profiles);
    else failures.push(harness);
  }
  return AiNativeHarnessCatalogSchema.parse({ profiles, failures });
}
export type CanonicalNativeHarnessCatalogReader = ((refresh: boolean, scope?: NativeObservationReadScope) => Promise<Catalog>)
  & { renewStale: (catalog: Catalog, scope: NativeObservationReadScope) => Promise<Catalog> };

export function createCanonicalNativeHarnessCatalogReader(reader: GenericHarnessModelCatalogReader,
  options: { hermesRuntimeSource?: AgentRuntimeSource; openclawRuntimeSource?: AgentRuntimeSource; now?: () => Date } = {},
): CanonicalNativeHarnessCatalogReader {
  let pending: { hermes: Promise<Catalog>; openclaw: Promise<Catalog> } | null = null;
  // Keep the explicit OpenCode discovery out of the passive read's in-flight slot.
  function codingRead(includeDisabledOpenCodeDiscovery: boolean) {
    const codingReads = new Map<boolean, Promise<Catalog>>();
    let hasListedModels = false;
    return (refresh: boolean): Promise<Catalog> => {
      const active = codingReads.get(refresh) ?? (!hasListedModels ? codingReads.get(!refresh) : undefined);
      if (active) return active;
      const options = { refresh, ...(includeDisabledOpenCodeDiscovery ? { includeDisabledOpenCodeDiscovery } : {}) };
      const result = Promise.resolve().then(() => reader.getCatalog(options)).then(canonicalCatalog)
        .then(catalog => {
          hasListedModels = catalog.profiles.length > 0;
          return catalog;
        }).catch((error: unknown): Catalog => {
          console.warn("[ai-providers] Native catalog unavailable", { errorClass: error instanceof Error ? error.name : "Unknown" });
          return { profiles: [], failures: ["pi", "opencode"] };
        }).finally(() => codingReads.delete(refresh));
      codingReads.set(refresh, result);
      return result;
    };
  }
  const passiveCoding = codingRead(false);
  const explicitCoding = codingRead(true);
  const now = options.now ?? (() => new Date());
  const renewStale = async (catalog: Catalog, scope: NativeObservationReadScope): Promise<Catalog> => {
    scope.signal?.throwIfAborted();
    // Coding metadata has a five-second lifetime; collect it after the slower
    // runtime renewal, within the same request budget, rather than aging it again.
    catalog = await renewStaleHermesObservation(catalog, options.hermesRuntimeSource, now, scope);
    const expired = (["pi", "opencode"] as const).filter(harness => catalog.profiles.some(profile => profile.harness === harness
      && profile.localObservation.staleAfter !== null && Date.parse(profile.localObservation.staleAfter) <= +now()));
    const coding = async (): Promise<Catalog> => {
      if (!expired.length || !reader.renewObservations || scope.deadline <= +now()) return catalog;
      const renewalDeadline = Math.min(scope.deadline, +now() + 1000);
      // Each completed harness keeps its own evidence. Waiting for a slow sibling
      // must not discard an observation accepted within this shared deadline.
      const results = await Promise.all(expired.map(async harness => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        try {
          const renewed = await Promise.race([
            reader.renewObservations!(projectCanonicalNativeHarnessCatalog({
              profiles: catalog.profiles.filter(profile => profile.harness === harness),
              failures: catalog.failures.filter(failure => failure === harness),
            })).then(canonicalCatalog),
            new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), Math.max(0, renewalDeadline - +now())); }),
            new Promise<never>((_, reject) => {
              onAbort = () => reject(scope.signal?.reason);
              scope.signal?.addEventListener("abort", onAbort, { once: true });
              if (scope.signal?.aborted) onAbort();
            }),
          ]);
          scope.signal?.throwIfAborted();
          if (!renewed || renewalDeadline <= +now()) return null;
          return { harness, profiles: renewed.profiles.filter(profile => profile.harness === harness) };
        } catch (error: unknown) {
          scope.signal?.throwIfAborted();
          console.warn("[ai-providers] Coding native observation unavailable", { errorClass: error instanceof Error ? error.name : "Unknown" });
          return null;
        } finally { if (timer) clearTimeout(timer); if (onAbort) scope.signal?.removeEventListener("abort", onAbort); }
      }));
      scope.signal?.throwIfAborted();
      const completed = results.filter(result => result !== null);
      if (!completed.length) return catalog;
      return { profiles: [...catalog.profiles.filter(profile => !completed.some(result => result.harness === profile.harness)),
        ...completed.flatMap(result => result.profiles)], failures: catalog.failures };
    };
    return coding();
  };
  const read = async (refresh: boolean, scope: NativeObservationReadScope = { deadline: +now() + 13000 }) => {
    scope.signal?.throwIfAborted();
    const codingRead = scope.includeDisabledOpenCodeDiscovery ? explicitCoding(refresh) : passiveCoding(refresh);
    if (!pending) {
      const hermes = options.hermesRuntimeSource
        ? Promise.resolve().then(() => {
          // A cached observation can expire during the other bounded catalog
          // probes. Renew native metadata without extending its five-second TTL.
          options.hermesRuntimeSource!.invalidate?.();
          return options.hermesRuntimeSource!(AbortSignal.timeout(6500));
        })
          .then((snapshot) => projectHermesObservationForRenewal(snapshot, now()))
          .catch((error: unknown): Catalog => {
            console.warn("[ai-providers] Hermes native catalog unavailable", { errorClass: error instanceof Error ? error.name : "Unknown" });
            return { profiles: [], failures: ["hermes"] };
          })
        : Promise.resolve<Catalog>({ profiles: [], failures: [] });
      const openclaw = options.openclawRuntimeSource ? Promise.resolve().then(() => {
        options.openclawRuntimeSource!.invalidate?.();
        return options.openclawRuntimeSource!(AbortSignal.timeout(6500));
      }).then(snapshot => projectOpenClawNativeCatalog(snapshot, (options.now ?? (() => new Date()))()))
        .catch((error: unknown): Catalog => { console.warn("[ai-providers] OpenClaw native catalog unavailable", { errorClass: error instanceof Error ? error.name : "Unknown" }); return { profiles: [], failures: ["openclaw"] }; })
        : Promise.resolve<Catalog>({ profiles: [], failures: [] });
      const attempt = { hermes, openclaw };
      pending = attempt;
      void Promise.allSettled([hermes, openclaw]).then(() => { if (pending === attempt) pending = null; });
    }
    const bounded = async (attempt: Promise<Catalog>, failures: Catalog["failures"]): Promise<Catalog> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      try {
        return await Promise.race([attempt, new Promise<Catalog>((_, reject) => {
          onAbort = () => reject(scope.signal?.reason);
          scope.signal?.addEventListener("abort", onAbort, { once: true });
          if (scope.signal?.aborted) onAbort();
        }), new Promise<Catalog>((resolve) => {
          timer = setTimeout(() => resolve({ profiles: [], failures }), Math.max(0, Math.min(6500, scope.deadline - +now())));
        })]);
      } finally { if (timer) clearTimeout(timer); if (onAbort) scope.signal?.removeEventListener("abort", onAbort); }
    };
    const [coding, hermes, openclaw] = await Promise.all([bounded(codingRead, ["pi", "opencode"]), bounded(pending.hermes, ["hermes"]), bounded(pending.openclaw, ["openclaw"])]);
    const hasRoom = coding.profiles.length + hermes.profiles.length <= 48;
    const profiles = [...coding.profiles, ...(hasRoom ? hermes.profiles : [])];
    const openclawHasRoom = profiles.length + openclaw.profiles.length <= 48;
    const catalog = AiNativeHarnessCatalogSchema.parse({ profiles: [...profiles, ...(openclawHasRoom ? openclaw.profiles : [])],
      failures: [...coding.failures, ...(hasRoom ? hermes.failures : ["hermes"]), ...(openclawHasRoom ? openclaw.failures : ["openclaw"])] });
    return scope.deferRenewal ? catalog : renewStale(catalog, scope);
  };
  return Object.assign(read, { renewStale });
}

/** Compatibility projection: all observations/defaults originate in canonical V3. */
export function projectCanonicalNativeHarnessCatalog(catalog: Catalog): GenericHarnessModelCatalog {
  const providers: GenericHarnessModelCatalog["providers"] = [];
  const nativeDefaults: GenericHarnessModelCatalog["nativeDefaults"] = {};
  for (const profile of catalog.profiles) {
    let provider = providers.find((candidate) => candidate.id === profile.providerId);
    if (!provider) { provider = { id: profile.providerId, displayName: profile.providerDisplayName, models: [] }; providers.push(provider); }
    for (const model of profile.models) if (!provider.models.some((candidate) => candidate.id === model.id)) provider.models.push(model);
    if (profile.defaultModelId) nativeDefaults[profile.harness] = profile.defaultModelId;
  }
  return { providers, nativeDefaults, failures: catalog.failures, accessSources: catalog.profiles.map((profile) => ProviderAccessSourceSchema.parse({
    id: `harness_${profile.harness}_${profile.providerId}`, kind: "harness_profile", harness: profile.harness,
    fundingKind: "owner_account", providerId: profile.providerId, accountId: null,
    displayName: `${profile.harness === "pi" ? "Pi" : profile.harness === "hermes" ? "Hermes" : profile.harness === "openclaw" ? "OpenClaw" : "OpenCode"} account`,
    readiness: { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" },
    localObservation: profile.localObservation, eligibleModelIds: profile.models.filter((model) => model.enabled).map((model) => model.id),
    usage: { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "access_source", reason: "provider_does_not_report", asOf: profile.localObservation.checkedAt },
  })) };
}
