import type { ProviderHarnessInstance, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import type { HarnessCatalogRow } from "./HarnessCatalogTable.js";
import type { HarnessRow } from "./StudioRoutesTable.js";

type InstallState = ProviderHarnessInstance["installState"];

/** What the V3 snapshot knows about a 93.6 row, for its 93.7 columns. */
export interface HarnessCatalogFacts {
  installState: InstallState;
  version?: string | null;
  /** Live models of the route's provider; null when the snapshot has no catalog for it. */
  modelCount: number | null;
}

export function harnessCatalogFacts(harness: ProviderHarnessInstance, snapshot: ProviderSettingsSnapshot | undefined): HarnessCatalogFacts {
  const provider = snapshot?.modelProviders.find((item) => item.id === harness.route.providerId);
  const live = harness.installState === "installed" && harness.routeAvailability !== "catalog_unavailable" && provider;
  return { installState: harness.installState, version: harness.version, modelCount: live ? provider.models.length : null };
}

/**
 * Figma 93.7 rows from the 93.6 rows (same names and statuses), with Found and Models from the V3 snapshot.
 * Discovery outside the snapshot (custom paths, non-native harnesses) waits for WS-15's backend.
 */
export function harnessCatalogRows(rows: readonly HarnessRow[], facts: ReadonlyMap<string, HarnessCatalogFacts>): HarnessCatalogRow[] {
  return rows.map((row) => {
    const fact = facts.get(row.id);
    const state = fact?.installState ?? "unknown";
    return {
      id: row.id,
      name: row.name,
      mark: { harness: row.harness },
      discovery: state === "unknown" || state === "installing" ? { state: "checking" }
        : state === "installed" ? { state: "found", ...(fact?.version ? { version: fact.version } : {}) }
        : { state: "not_found_on_path" },
      models: state === "unknown" ? { state: "discovering" }
        : fact?.modelCount != null ? { state: "live", count: fact.modelCount } : { state: "unknown" },
      status: row.status,
    };
  });
}
