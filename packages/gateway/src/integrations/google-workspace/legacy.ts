import { resolveIntegrationConnection } from "../connection-selection.js";
import type { GoogleWorkspaceRuntime } from "./runtime.js";
import { GOOGLE_WORKSPACE_SERVICES, isGoogleWorkspaceService, isWorkspaceAccountId } from "./types.js";

export const RECONNECT_SERVICES: readonly string[] = ["gmail", ...GOOGLE_WORKSPACE_SERVICES];
export const WORKSPACE_RECONNECT = { error: "Reconnect this account in Matrix to continue." };

type LegacyPolicy = Pick<GoogleWorkspaceRuntime, "legacyRetired" | "eligible">;
type Connection = { id: string; service: string; pipedream_account_id: string; account_label: string };

export async function retiredWorkspaceServices(runtime: LegacyPolicy | undefined, owner: string): Promise<readonly string[]> {
  if (!runtime) return [];
  const retired = await Promise.all(GOOGLE_WORKSPACE_SERVICES.map(service => runtime.legacyRetired(owner, service)));
  return GOOGLE_WORKSPACE_SERVICES.filter((_, index) => retired[index]);
}

export async function filterRetiredWorkspaceConnections<T extends Connection>(runtime: LegacyPolicy | undefined,
  owner: string, service: string, rows: T[], label?: string, connectionId?: string,
) {
  const retired = await runtime?.legacyRetired(owner, service) ?? false;
  // A verified ID disambiguates same-label Matrix and legacy accounts before retirement filtering.
  if (connectionId && isGoogleWorkspaceService(service)) {
    const pinned = rows.find(row => row.id === connectionId && row.service === service
      && (label === undefined || row.account_label === label));
    if (pinned) rows = [pinned];
  }
  if (!retired) {
    // A disabled native grant must not mask a usable legacy default. Never redirect a saved choice.
    const native = (row: T) => row.service === service && isWorkspaceAccountId(row.pipedream_account_id);
    const selectable = !label && !connectionId && rows.some(native) && !await runtime?.eligible(owner, service)
      ? rows.filter(row => !native(row)) : rows;
    return { rows: selectable, retired, reconnect: false };
  }
  if (label && !connectionId && resolveIntegrationConnection(rows, service, label).kind === "ambiguous") {
    return { rows, retired, reconnect: false };
  }
  const legacy = (row: T) => row.service === service && !isWorkspaceAccountId(row.pipedream_account_id);
  const selectable = rows.filter(row => !legacy(row));
  const matches = (row: T) => row.service === service && (connectionId ? row.id === connectionId : !label || row.account_label === label);
  return { rows: selectable, retired,
    reconnect: rows.some(row => legacy(row) && matches(row)) && !selectable.some(matches) };
}
