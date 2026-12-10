import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AiProviderSnapshotV3Schema } from "@matrix-os/contracts";
import { ProviderSettingsStore } from "../../packages/gateway/src/ai-providers/provider-settings-store";
import { initialProviderSettingsConfiguration, writeProviderJsonAtomic } from "../../packages/gateway/src/ai-providers/provider-settings-persistence";
import { bindNativeAccountMetadata, nativeAccountPrincipalFingerprint } from "../../packages/gateway/src/ai-providers/native-account-metadata-binding";
import { normalizeCodexNativeAccountMetadata, type CodexNativeAccountMetadata, type CodexNativeAccountMetadataReader } from "../../packages/gateway/src/ai-providers/codex-native-account-metadata";
import { providerSettingsCanonicalFixture, PROVIDER_SETTINGS_NOW } from "../gateway/provider-settings-test-support";

/**
 * A real Provider Settings store (canonical V3 inventory -> saved configuration -> projector)
 * for an owner whose Codex runs on their own ChatGPT login and whose Pi runs on their own
 * Anthropic API key. Only the native Codex identity reader is fake, at the store's own seam;
 * no Codex app-server, allowance probe or network is involved.
 */
export const NATIVE_CODEX_ACCOUNT_ID = "owner_codex";
export const PI_KEY_ACCOUNT_ID = "owner_anthropic";
export const NATIVE_CODEX_MODEL = "gpt-5.6-sol";

export type NativeCodexIdentity = "signed_in" | "signed_out" | "hangs" | "fails";

export async function createNativeCodexSettings(options: { consent?: boolean; now?: Date } = {}) {
  const now = options.now ?? PROVIDER_SETTINGS_NOW;
  const canonical = providerSettingsCanonicalFixture();
  canonical.refreshedAt = now.toISOString();
  const unknown = { state: "unknown" as const, checkedAt: null, staleAfter: null, action: "retry" as const, safeReason: "unknown" as const };
  const ready = { state: "ready" as const, checkedAt: now.toISOString(), staleAfter: new Date(+now + 5 * 60_000).toISOString(), action: "none" as const, safeReason: null };
  for (const value of [...canonical.accessSources, ...canonical.accounts, ...canonical.instances.map(instance => instance.readiness)]) Object.assign(value, ready);
  // Codex: the owner's native ChatGPT login, exactly as the canonical inventory names it.
  canonical.drivers.push({ ...canonical.drivers[1]!, id: "codex", displayName: "Codex" });
  canonical.accessSources.push({ ...canonical.accessSources[1]!, id: "owner_openai_profile", vendor: "openai", accountLabel: "Codex",
    eligibleModelIds: [NATIVE_CODEX_MODEL], ...unknown,
    localObservation: { state: "present_unverified", checkedAt: now.toISOString(), staleAfter: new Date(+now + 5_000).toISOString() } });
  canonical.accounts.push({ ...canonical.accounts[0]!, id: NATIVE_CODEX_ACCOUNT_ID, vendor: "openai", authMethod: "provider_profile", accountLabel: "Codex", ...unknown });
  canonical.instances.push({ ...canonical.instances[1]!, id: "codex_owner", driverId: "codex", accountId: NATIVE_CODEX_ACCOUNT_ID,
    accessSourceId: "owner_openai_profile", vendor: "openai", readiness: unknown, modelIds: [NATIVE_CODEX_MODEL], defaultModelId: null });
  canonical.models.push({ ...canonical.models[0]!, id: NATIVE_CODEX_MODEL, vendor: "openai", eligibleAccessSourceIds: ["owner_openai_profile"],
    dataPolicies: [{ accessSourceId: "owner_openai_profile", route: "owner_direct", disclosureKey: "owner-openai" }] });
  // Pi: the owner's own Anthropic API key.
  canonical.drivers.push({ ...canonical.drivers[1]!, id: "pi", displayName: "Pi" });
  const key = canonical.accessSources.find(source => source.id === "owner_anthropic_profile")!;
  Object.assign(key, { id: "owner_anthropic_key", fundingKind: "owner_api_key", credentialGeneration: "66c97608-8c68-4f4a-9ea1-a3342d0447c0" });
  Object.assign(canonical.accounts.find(account => account.id === PI_KEY_ACCOUNT_ID)!, { authMethod: "api_key" });
  canonical.instances.find(instance => instance.id === "kernel_owner")!.accessSourceId = key.id;
  for (const model of canonical.models) {
    model.eligibleAccessSourceIds = model.eligibleAccessSourceIds.map(id => id === "owner_anthropic_profile" ? key.id : id);
    for (const policy of model.dataPolicies) if (policy.accessSourceId === "owner_anthropic_profile") policy.accessSourceId = key.id;
  }
  AiProviderSnapshotV3Schema.parse(canonical);

  const metadata = bindNativeAccountMetadata(normalizeCodexNativeAccountMetadata({ account: { type: "chatgpt", email: "fixture@example.test", planType: "pro" } },
    undefined, now)!, async () => true, "unchanged-private-fixture-principal") as CodexNativeAccountMetadata;
  const config = initialProviderSettingsConfiguration(canonical, undefined, now);
  const codex = config.harnesses.find(row => row.harness === "codex")!;
  Object.assign(codex, { enabled: true, selectedAccountId: NATIVE_CODEX_ACCOUNT_ID, accessSourceId: "owner_openai_profile",
    route: { kind: "fixed", providerId: "openai", modelId: NATIVE_CODEX_MODEL } });
  if (options.consent !== false) {
    codex.nativeAccountGeneration = nativeAccountPrincipalFingerprint(metadata)!;
    codex.nativeAccountConsentRevision = config.revision;
  }
  const pi = config.harnesses.find(row => row.harness === "pi");
  const piRow = { id: "harness_pi", driverId: "pi", harness: "pi" as const, displayName: "Pi", accentColor: null, enabled: true,
    selectedAccountId: PI_KEY_ACCOUNT_ID, accessSourceId: key.id,
    route: { kind: "configurable" as const, providerId: "anthropic", modelId: "claude-sonnet-5" } };
  if (pi) Object.assign(pi, piRow, { enablementOrigin: undefined });
  else config.harnesses.push(piRow);
  // Claude is not part of these journeys.
  config.harnesses = config.harnesses.filter(row => row.harness !== "claude");

  const homePath = await mkdtemp(join(tmpdir(), "native-codex-settings-"));
  await writeProviderJsonAtomic(join(homePath, "system/ai-providers/settings.json"), config);
  let identity: NativeCodexIdentity = "signed_in";
  const reads: Array<{ includeUsage?: boolean }> = [];
  // A slow identity read the test completes by hand: `started` settles when the read begins.
  let gate: { started: () => void; released: Promise<void> } | undefined;
  const slowRead = async () => {
    if (!gate) return;
    gate.started();
    await gate.released;
  };
  const native: CodexNativeAccountMetadataReader = async (readOptions) => {
    reads.push({ includeUsage: readOptions?.includeUsage });
    await slowRead();
    if (identity === "hangs") return await new Promise<never>(() => {});
    if (identity === "fails") throw new Error("native identity unavailable");
    return identity === "signed_in" ? metadata : null;
  };
  native.observeIdentity = async () => {
    reads.push({ includeUsage: false });
    await slowRead();
    if (identity === "hangs") return await new Promise<never>(() => {});
    if (identity === "fails") throw new Error("native identity unavailable");
    return identity === "signed_in" ? { state: "observed", metadata } : { state: "signed_out", metadata: null };
  };
  const store = new ProviderSettingsStore({ homePath, now: () => now,
    providerSnapshotReader: { getSnapshot: async () => structuredClone(canonical) }, codexNativeAccountMetadataReader: native });
  return {
    store, homePath, now, reads,
    setIdentity(next: NativeCodexIdentity) { identity = next; },
    /** Holds every identity read until `release()`; `started` resolves once a read is in flight. */
    slowIdentity() {
      let started!: () => void;
      let release!: () => void;
      const startedPromise = new Promise<void>((resolve) => { started = resolve; });
      gate = { started, released: new Promise<void>((resolve) => { release = resolve; }) };
      return { started: startedPromise, release };
    },
    async close() { await rm(homePath, { recursive: true, force: true }); },
  };
}
