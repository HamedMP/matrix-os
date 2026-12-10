import { ProviderSettingsSnapshotSchema, type ProviderSettingsSnapshot } from "@matrix-os/contracts";
import type { ProviderSettingsConfiguration } from "./provider-settings-persistence.js";
import { GENERIC_HARNESS_CATALOG } from "./provider-settings-projector.js";

// Restore saved routing preferences without carrying forward execution or account evidence.
export function settingsDiscoveryPreview(
  config: ProviderSettingsConfiguration | null, now: Date, supported: readonly string[] = [],
): ProviderSettingsSnapshot {
  return ProviderSettingsSnapshotSchema.parse({
    contractVersion: 1,
    projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 0 },
    revision: config?.revision ?? 0,
    refreshedAt: now.toISOString(),
    access: { mode: "read_only", reason: "runtime_unavailable" },
    supportedActions: [],
    modelProviders: [],
    accounts: [],
    accessSources: [],
    gatewayPolicy: null,
    harnessCatalog: GENERIC_HARNESS_CATALOG.map(({ harness, displayName }) => {
      const available = supported.includes(harness);
      return {
        harness, displayName, installState: "unknown", available, runnable: false,
        setupAction: available ? "retry" : "none",
        safeReason: available ? "install_state_unknown" : "runtime_not_supported",
      };
    }),
    harnesses: config?.harnesses.map(row => ({
      id: row.id, harness: row.harness, displayName: row.displayName, accentColor: row.accentColor,
      enabled: false, configuredEnabled: row.enabled, route: row.route, routeAvailability: "catalog_unavailable",
      version: null, installState: "unknown", authState: "unknown", loginMethods: [], recommendedLoginMethod: null,
      connectivity: "offline", accountIds: [], selectedAccountId: null, accessSourceId: null, activeChatCount: 0,
    })) ?? [],
  });
}
