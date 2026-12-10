import type { ProviderAccessSource, ProviderAccount, ProviderHarnessInstance, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { resolveHarnessConnection } from "./harness-connection.js";
import { nativeClaudeConnection } from "./legacy-claude-connection.js";
import { studioCatalogStatus, studioRoutePresentation } from "./studio-route-presentation.js";
import { resolvedWorkflowRowStatus } from "./workflow-row-status.js";

/** Statuses that mean the harness can run a chat or terminal now. */
const READY_STATUSES = new Set(["Ready", "Connected"]);

export interface HarnessRowStatusInput {
  sources: readonly ProviderAccessSource[];
  accounts?: readonly ProviderAccount[];
  /** The Studio snapshot when the surface shows Studio routes (desktop Studio, both mobile shells). */
  studioSnapshot?: ProviderSettingsSnapshot;
  /** A workflow in flight for this row ("Installing", "Connecting", …). */
  statusOverride?: string;
  /** When a native Claude login was last observed; defaults to `now`. */
  nativeObservation?: { now: number; observedAt: number };
}

export type HarnessRowStatus = Partial<ReturnType<typeof studioRoutePresentation>> & {
  status: string;
  /** The harness can run now (Ready or Connected). */
  ready: boolean;
  disabledRoute?: boolean;
  unavailable?: boolean;
};

/**
 * One harness row's status, the same on every surface (ws17; CLAUDE.md "share one runnable-route predicate"): the
 * connection status, a verified native Claude login, then, with Studio routes, the route presentation (Ready, Disabled,
 * Route unavailable, credit states) and a catalog setup status. React-free so Web Mobile and Native Mobile import it.
 */
export function harnessRowStatus(harness: ProviderHarnessInstance, input: HarnessRowStatusInput, now: number = Date.now()): HarnessRowStatus {
  const sources = [...input.sources];
  const accounts = input.accounts ?? [];
  const source = resolveHarnessConnection(harness, accounts, sources).source;
  const native = nativeClaudeConnection(harness, accounts, sources, input.nativeObservation?.now, input.nativeObservation?.observedAt);
  const connection = resolvedWorkflowRowStatus(harness, source, input.statusOverride);
  const snapshot = input.studioSnapshot;
  const setup = snapshot?.harnessCatalog?.find((entry) => entry.harness === harness.harness && entry.available && entry.setupAction === "open_terminal");
  const route = snapshot && studioRoutePresentation(harness, sources, snapshot, input.statusOverride === "Connecting" ? "Connecting" : connection, now);
  const row: Omit<HarnessRowStatus, "ready"> = {
    status: native ? "Connected" : connection,
    ...route,
    ...(setup ? { status: studioCatalogStatus(setup, connection), disabledRoute: harness.configuredEnabled === false,
      unavailable: route?.unavailable || route?.status === "Route unavailable" } : {}),
  };
  return { ...row, ready: READY_STATUSES.has(row.status) };
}

/** The Studio row status straight from a provider settings snapshot (its sources and accounts). */
export function harnessRowStatusFromSnapshot(harness: ProviderHarnessInstance, snapshot: ProviderSettingsSnapshot, now: number = Date.now()): HarnessRowStatus {
  return harnessRowStatus(harness, { sources: snapshot.accessSources, accounts: snapshot.accounts, studioSnapshot: snapshot }, now);
}
