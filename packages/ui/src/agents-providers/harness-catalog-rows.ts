import {
  ProviderHarnessKindSchema, type ProviderHarnessDiscovery, type ProviderHarnessDiscoveryEntry, type ProviderHarnessInstance,
  type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import type { HarnessCatalogRow } from "./HarnessCatalogTable.js";
import type { HarnessRow } from "./StudioRoutesTable.js";
import { ProviderSettingsTransportError } from "./provider-settings-controller.js";

type InstallState = ProviderHarnessInstance["installState"];

/** What the V3 snapshot knows about a 93.6 row, for its 93.7 columns when local discovery is unavailable. */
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
 * A row from the V3 snapshot alone. 'Found' is reserved for discovery (WS-15 753b33c6ab), so an install the snapshot
 * reports reads 'Installed · path unverified'. An unknown install reads 'Checking…' only while a check runs (QA
 * c12cf3d727): otherwise it settles, matching the 93.6 status beside it.
 */
function snapshotRow(row: HarnessRow, fact: HarnessCatalogFacts | undefined, checking: boolean): HarnessCatalogRow {
  const state = fact?.installState ?? "unknown";
  const pending = state === "installing" || state === "unknown" && checking;
  return {
    id: row.id, name: row.name, mark: { harness: row.harness },
    discovery: pending ? { state: "checking" } : state === "unknown" ? { state: "unknown" }
      : state === "installed" ? { state: "installed", ...(fact?.version ? { version: fact.version } : {}) }
      : { state: "not_found_on_path" },
    models: pending ? { state: "discovering" }
      : state === "installed" && fact?.modelCount != null ? { state: "live", count: fact.modelCount } : { state: "unknown" },
    status: row.status,
  };
}

function discoveredColumns(entry: ProviderHarnessDiscoveryEntry): Pick<HarnessCatalogRow, "discovery" | "models"> {
  const { binary } = entry;
  return {
    discovery: binary.state === "found"
      ? { state: "found", ...(binary.version ? { version: binary.version } : {}), pathLabel: binary.pathLabel }
      : { state: binary.state },
    models: entry.models?.live ? { state: "live", count: entry.models.count }
      : binary.state === "checking" ? { state: "discovering" } : { state: "unknown" },
  };
}

/** A discovered harness Matrix can't run yet: its status says what the computer has. */
function discoveredStatus(entry: ProviderHarnessDiscoveryEntry): string {
  if (entry.binary.state === "checking") return "Checking";
  if (entry.binary.state === "not_found_on_path") return "Not found";
  // WS-15 safety opt-in: installed, but its folder failed the trust check.
  if (entry.binary.state === "blocked") return "Not used";
  return entry.models?.live ? "Ready" : "Found";
}

function discoveredMark(entry: ProviderHarnessDiscoveryEntry): HarnessCatalogRow["mark"] {
  const kind = ProviderHarnessKindSchema.safeParse(entry.id);
  if (kind.success) return { harness: kind.data };
  if (entry.id === "antigravity") return { agent: "antigravity" };
  return { letter: entry.displayName.charAt(0).toUpperCase() };
}

/**
 * Figma 93.7 rows. The 93.6 rows come first with their names and statuses; with WS-15's local discovery
 * (2798 §3.5.1) Found and Models come from the computer and every other discovered harness gets a row. Without it,
 * Found and Models come from the V3 snapshot.
 */
export function harnessCatalogRows(
  rows: readonly HarnessRow[], facts: ReadonlyMap<string, HarnessCatalogFacts>, discovery?: ProviderHarnessDiscovery,
  options: { checking?: boolean } = {},
): HarnessCatalogRow[] {
  const entries = discovery && discovery.state !== "unavailable" ? discovery.harnesses : [];
  const checking = options.checking === true || discovery?.state === "checking";
  const used = new Set<string>();
  const known = rows.map((row): HarnessCatalogRow => {
    const entry = entries.find((item) => item.id === row.harness);
    if (!entry) return snapshotRow(row, facts.get(row.id), checking);
    used.add(entry.id);
    // Discovery can miss a harness the computer runs (QA 9d3d279865); an installed one never reads 'Not found'.
    const fact = facts.get(row.id);
    if (entry.binary.state === "not_found_on_path" && fact?.installState === "installed") {
      return { ...snapshotRow(row, fact, checking), id: entry.id, discovery: { state: "installed", ...(fact.version ? { version: fact.version } : {}) } };
    }
    // The discovery id is what Set path writes to. Without a discovered count, the snapshot's live count stays.
    const columns = discoveredColumns(entry);
    const models = !entry.models && fact?.modelCount != null ? { state: "live" as const, count: fact.modelCount } : columns.models;
    return { id: entry.id, name: row.name, mark: { harness: row.harness }, discovery: columns.discovery, models, status: row.status };
  });
  const extra = entries.filter((entry) => !used.has(entry.id)).map((entry): HarnessCatalogRow => ({
    id: entry.id, name: entry.displayName, mark: discoveredMark(entry), ...discoveredColumns(entry), status: discoveredStatus(entry),
  }));
  return [...known, ...extra];
}

export interface HarnessPathWriter {
  setHarnessPath?(id: string, input: { baseRevision: number; path: string | null }, signal?: AbortSignal): Promise<{ revision: number }>;
}

/**
 * Set path (93.7) at the discovery revision the owner saw, then re-read. A stale revision re-reads too, so the table
 * shows the computer's current paths; it reports false so the UI can say it didn't save.
 */
export async function setHarnessPathAndRefresh(
  writer: HarnessPathWriter, discovery: ProviderHarnessDiscovery, refresh: () => Promise<unknown>, id: string, path: string | null,
): Promise<boolean> {
  if (!writer.setHarnessPath) return false;
  try {
    await writer.setHarnessPath(id, { baseRevision: discovery.revision, path });
  } catch (failure: unknown) {
    console.warn("[harness-path] save failed", failure instanceof ProviderSettingsTransportError ? failure.code : failure instanceof Error ? failure.name : typeof failure);
    if (failure instanceof ProviderSettingsTransportError && failure.code === "revision_conflict") await refresh();
    return false;
  }
  await refresh();
  return true;
}
