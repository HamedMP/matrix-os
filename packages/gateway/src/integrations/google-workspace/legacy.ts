import { resolveIntegrationConnection } from "../connection-selection.js";
import type { GoogleWorkspaceRuntime } from "./runtime.js";
import { GOOGLE_WORKSPACE_SERVICES, WORKSPACE_OAUTH_SERVICES, isWorkspaceAccountId, isWorkspaceOAuthService } from "./types.js";

export const RECONNECT_SERVICES: readonly string[] = ["gmail", ...GOOGLE_WORKSPACE_SERVICES, "linear"];
export const WORKSPACE_RECONNECT = { error: "Reconnect this account in Matrix to continue." };

type LegacyPolicy = Pick<GoogleWorkspaceRuntime, "legacyRetired" | "eligible">;
type Connection = { id: string; service: string; pipedream_account_id: string; account_label: string; status: string };

export async function retiredWorkspaceServices(runtime: LegacyPolicy | undefined, owner: string): Promise<readonly string[]> {
  if (!runtime) return [];
  const retired = await Promise.all(WORKSPACE_OAUTH_SERVICES.map(service => runtime.legacyRetired(owner, service)));
  return WORKSPACE_OAUTH_SERVICES.filter((_, index) => retired[index]);
}

export async function selectWorkspaceConnection<T extends Connection>(runtime: LegacyPolicy | undefined,
  owner: string, service: string, rows: T[], label?: string, connectionId?: string,
) {
  const retired = await runtime?.legacyRetired(owner, service) ?? false;
  const select = (candidates: T[]) => resolveIntegrationConnection(candidates, service, label, connectionId);
  // The same label can refer to different provider accounts throughout a rollout or rollback.
  // Check saved labels before hiding expired, disabled or retired connections.
  if (label && !connectionId && isWorkspaceOAuthService(service)) {
    const selection = select(rows);
    if (selection.kind === "ambiguous") return { selection, retired, reconnect: false };
    // An expired label must not become a discovery miss when native consent is disabled.
    if (selection.kind === "found" && selection.connection.status === "expired") return { selection, retired, reconnect: true };
  }
  if (!retired) {
    // Implicit selection can continue through the legacy grant while native consent is disabled.
    const native = (row: T) => row.service === service && isWorkspaceAccountId(row.pipedream_account_id);
    const selectable = !connectionId && rows.some(native) && !await runtime?.eligible(owner, service)
      ? rows.filter(row => !native(row)) : rows;
    return { selection: select(selectable), retired, reconnect: false };
  }
  const legacy = (row: T) => row.service === service && !isWorkspaceAccountId(row.pipedream_account_id);
  const selectable = rows.filter(row => !legacy(row));
  const matches = (row: T) => row.service === service && (connectionId ? row.id === connectionId : !label || row.account_label === label);
  return { selection: select(selectable), retired,
    reconnect: rows.some(row => legacy(row) && matches(row)) && !selectable.some(matches) };
}
