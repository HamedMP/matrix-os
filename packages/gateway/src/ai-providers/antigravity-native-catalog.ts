import { AiNativeHarnessCatalogSchema, ProviderAccessSourceSchema, type AiProviderSnapshotV3, type ProviderAccessSource } from "@matrix-os/contracts";
import { ANTIGRAVITY_PROVIDER_ID, type AntigravityProbeResult } from "../coding-agents/antigravity-cli.js";

type Catalog = NonNullable<AiProviderSnapshotV3["nativeHarnessCatalog"]>;
type Profile = Catalog["profiles"][number];
export const ANTIGRAVITY_ACCESS_SOURCE_ID = "harness_antigravity";

/**
 * Antigravity's model inventory and sign-in verdict come from one `agy models`
 * run. Ready lists Google-served models; signed out keeps an empty profile so
 * Settings can say so; a failed probe is a catalog failure; missing is absent.
 */
export function projectAntigravityNativeCatalog(result: AntigravityProbeResult): Catalog {
  const base = {
    harness: "antigravity" as const, providerId: ANTIGRAVITY_PROVIDER_ID, providerDisplayName: "Antigravity",
    localObservation: { state: "unknown" as const, checkedAt: null, staleAfter: null },
  };
  if (result.state === "missing") return { profiles: [], failures: [] };
  if (result.state === "unavailable") return { profiles: [], failures: ["antigravity"] };
  const profile: Profile = result.state === "signed_out"
    ? { ...base, models: [], defaultModelId: null,
      readiness: { state: "auth_required", checkedAt: null, staleAfter: null, action: "connect", safeReason: "auth" } }
    : { ...base, models: result.models.map((model) => ({ ...model, enabled: true })), defaultModelId: result.defaultModelId,
      readiness: { state: "ready", checkedAt: result.checkedAt, staleAfter: result.staleAfter, action: "none", safeReason: null } };
  const parsed = AiNativeHarnessCatalogSchema.safeParse({ profiles: [profile], failures: [] });
  if (parsed.success) return parsed.data;
  console.warn("[ai-providers] Antigravity catalog rejected");
  return { profiles: [], failures: ["antigravity"] };
}

/** The harness-owned "Antigravity account" source: owner-funded, no provider account. */
export function antigravityAccessSource(profile: Profile): ProviderAccessSource {
  const readiness = profile.readiness ?? { state: "unknown", checkedAt: null, staleAfter: null, action: "retry", safeReason: "unknown" };
  return ProviderAccessSourceSchema.parse({
    id: ANTIGRAVITY_ACCESS_SOURCE_ID, kind: "harness_profile", harness: "antigravity",
    fundingKind: "owner_account", providerId: ANTIGRAVITY_PROVIDER_ID, accountId: null,
    displayName: "Antigravity account", readiness,
    eligibleModelIds: readiness.state === "ready" ? profile.models.filter((model) => model.enabled).map((model) => model.id) : [],
    usage: { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "access_source",
      reason: readiness.state === "ready" ? "provider_does_not_report" : "not_authenticated", asOf: readiness.checkedAt },
  });
}
