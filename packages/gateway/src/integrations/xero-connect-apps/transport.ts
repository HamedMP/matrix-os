import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { xeroConnectionsSchema } from "../catalog-bound-action.js";
import { FINANCE_WRITE_ACTIONS } from "../finance-writes.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { CATALOG_SERVICE_REGISTRY } from "../registry-catalog.js";

const xeroOrigin = "https://api.xero.com";
const connectionsUrl = xeroOrigin + "/connections";
const responseCap = 1024 * 1024;
const service = "xero_accounting_api";
const actions = { ...CATALOG_SERVICE_REGISTRY[service].actions, ...FINANCE_WRITE_ACTIONS[service] };
const actionScopes: Readonly<Record<string, string>> = {
  list_invoices: "accounting.invoices.read", get_invoice: "accounting.invoices.read",
  list_payments: "accounting.payments.read", list_bank_transactions: "accounting.banktransactions.read",
  list_contacts: "accounting.contacts", create_contact: "accounting.contacts", update_contact: "accounting.contacts",
};

export class XeroConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function createXeroConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, input) => {
    const action = Object.hasOwn(actions, input.actionId) ? actions[input.actionId] : undefined;
    const parsed = action?.paramsSchema?.safeParse(input.params ?? {});
    if (!action?.directApi || !parsed?.success) throw new XeroConnectError();
    const scope = actionScopes[input.actionId];
    if (scope && !credential.scopes.includes(scope)) throw new XeroConnectError(403);
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([deadline, input.signal]) : deadline;
    const request = async (target: string, method: string, signal: AbortSignal, tenantId?: string, body?: string) => {
      const response = await withinIntegrationDeadline(() => fetcher(target, { method, signal, redirect: "error",
        headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json",
          ...(tenantId ? { "xero-tenant-id": tenantId } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        ...(body !== undefined ? { body } : {}),
      }), signal);
      if (response.ok) return response;
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new XeroConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    };

    await input.beforeSend?.();
    const connectionResponse = await request(connectionsUrl, "GET", admission);
    const data = await readGoogleWorkspaceJson(connectionResponse, responseCap, admission);
    const connections = xeroConnectionsSchema.safeParse(data);
    if (!connections.success) throw new XeroConnectError();
    if (input.actionId === "list_organizations") return { data };

    const fields = parsed.data as Record<string, unknown>;
    const tenantId = String(fields.tenantId).toLowerCase();
    if (!connections.data.some(connection => String(connection.tenantId).toLowerCase() === tenantId)) throw new XeroConnectError(403);
    const api = action.directApi;
    const url = new URL(typeof api.url === "function" ? api.url(fields) : api.url);
    if (url.origin !== xeroOrigin || !url.pathname.startsWith("/api.xro/2.0/") || url.username || url.password || url.hash) {
      throw new XeroConnectError();
    }
    const query = api.mapParams?.(fields);
    if (query) url.search = new URLSearchParams(query).toString();
    const body = api.mapBody ? JSON.stringify(api.mapBody(fields)) : undefined;
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = action.risk === "read" ? admission : deadline;
    const response = await request(url.href, api.method, signal, tenantId, body);
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (action.risk === "read") throw error;
      console.warn("[xero-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
