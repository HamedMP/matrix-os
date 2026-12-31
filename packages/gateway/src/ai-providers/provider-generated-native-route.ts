import { isAntigravityNativeRoute, isLocallyObservedNativeHarnessRoute, type AiProviderSnapshotV3, type ProviderAccessSource } from "@matrix-os/contracts";
import type { GenericHarnessModelCatalog } from "./generic-harness-model-catalog.js";
import type { HarnessConfiguration } from "./provider-settings-persistence.js";

/** The live probe's first model, only while agy reports a signed-in catalog. */
export function antigravityReadyRoute(catalog: GenericHarnessModelCatalog | undefined) {
  const modelId = catalog?.nativeDefaults?.antigravity;
  const source = catalog?.accessSources.find((candidate) => candidate.harness === "antigravity");
  if (!modelId || !source || source.readiness.state !== "ready" || catalog?.failures.includes("antigravity")) return null;
  const route = { kind: "fixed" as const, providerId: source.providerId, modelId };
  return isAntigravityNativeRoute({ harness: "antigravity", accessSourceId: source.id, route }, source)
    ? { route, source, eligibleModelIds: new Set(source.eligibleModelIds) } : null;
}

export function generatedNativeHarnessConfiguration(
  driver: AiProviderSnapshotV3["drivers"][number], catalog: GenericHarnessModelCatalog | undefined, now: Date,
): HarnessConfiguration | null {
  if (driver.id === "antigravity") {
    // Appears once agy is signed in; enabled because the probe just proved it runnable.
    const ready = antigravityReadyRoute(catalog);
    if (!ready || driver.installState !== "installed" || driver.health !== "ready") return null;
    return { id: "harness_antigravity", driverId: "antigravity", harness: "antigravity", displayName: driver.displayName,
      accentColor: null, enabled: true, enablementOrigin: "generated_default", selectedAccountId: null,
      accessSourceId: ready.source.id, route: ready.route };
  }
  if ((driver.id !== "pi" && driver.id !== "opencode" && driver.id !== "hermes" && driver.id !== "openclaw") || !catalog || catalog.failures.includes(driver.id)) return null;
  const modelId = catalog.nativeDefaults?.[driver.id];
  if (!modelId) return null;
  const source = catalog.accessSources.find((candidate) => candidate.kind === "harness_profile" && candidate.harness === driver.id
    && candidate.eligibleModelIds.includes(modelId) && catalog.providers.some((provider) => provider.id === candidate.providerId
      && provider.models.some((model) => model.id === modelId && model.enabled)));
  if (!source) return null;
  const qualified = { ...source, readiness: { ...source.readiness, state: "unknown" as const } };
  return {
    id: `harness_${driver.id}`, driverId: driver.id, harness: driver.id, displayName: driver.displayName, accentColor: null,
    enabled: driver.installState === "installed" && driver.health !== "unavailable" && driver.health !== "stopped"
      && isLocallyObservedNativeHarnessRoute({ harness: driver.id, accessSourceId: source.id, route: { kind: "configurable", providerId: source.providerId, modelId } }, qualified, now),
    enablementOrigin: "generated_default", selectedAccountId: null, accessSourceId: source.id,
    route: { kind: "configurable", providerId: source.providerId, modelId },
  };
}

/** Model discovery alone cannot authenticate the selected native credential. */
export function qualifyGeneratedNativeSource(
  source: ProviderAccessSource, canonical: AiProviderSnapshotV3, generatedSourceIds: ReadonlySet<string>,
): ProviderAccessSource {
  // Antigravity readiness is the remote `agy models` verdict, not local discovery.
  if (source.kind !== "harness_profile" || source.harness === "antigravity" || !generatedSourceIds.has(source.id)) return source;
  const driver = canonical.drivers.find((candidate) => candidate.id === source.harness);
  return { ...source, readiness: {
    state: driver?.health === "stopped" ? "auth_required" : "unknown", checkedAt: null, staleAfter: null,
    action: driver?.health === "stopped" ? "connect" : "retry", safeReason: "unknown",
  } };
}
