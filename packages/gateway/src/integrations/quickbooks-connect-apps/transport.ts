import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { FINANCE_WRITE_ACTIONS } from "../finance-writes.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction, GoogleWorkspaceActionInput, GoogleWorkspaceCredential } from "../google-workspace/types.js";
import { CATALOG_SERVICE_REGISTRY } from "../registry-catalog.js";
import { QUICKBOOKS_ACCOUNTING_SCOPE, quickBooksApiOrigins, quickBooksRealmOf, type QuickBooksClient } from "./identity.js";

const actions = { ...CATALOG_SERVICE_REGISTRY.quickbooks.actions, ...FINANCE_WRITE_ACTIONS.quickbooks };
const responseCap = 1024 * 1024;

export class QuickBooksConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function checkQuickBooksCompany(client: QuickBooksClient, credential: GoogleWorkspaceCredential, input: GoogleWorkspaceActionInput) {
  const realm = quickBooksRealmOf(credential.subject, client.environment);
  if (!realm || credential.clientId !== client.clientId || !credential.scopes.includes(QUICKBOOKS_ACCOUNTING_SCOPE)
    || input.params?.companyId !== realm) throw new QuickBooksConnectError(403);
  return realm;
}

export function createQuickBooksConnectAction(client: QuickBooksClient & { fetcher?: typeof fetch }): GoogleWorkspaceAction {
  const fetcher = client.fetcher ?? fetch;
  return async (credential, input) => {
    const realm = checkQuickBooksCompany(client, credential, input);
    const action = Object.hasOwn(actions, input.actionId) ? actions[input.actionId] : undefined;
    const api = action?.directApi;
    const parsed = action?.paramsSchema?.safeParse(input.params);
    if (!api || !parsed?.success) throw new QuickBooksConnectError();
    const params = parsed.data as Record<string, unknown>;
    const isRead = action.risk === "read";
    if (isRead ? api.method !== "GET" : action.risk !== "write" || api.method !== "POST" || !api.mapBody) {
      throw new QuickBooksConnectError();
    }
    const catalogUrl = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    if (catalogUrl.origin !== quickBooksApiOrigins.production || !catalogUrl.pathname.startsWith(`/v3/company/${realm}/`)
      || catalogUrl.username || catalogUrl.password || catalogUrl.hash) throw new QuickBooksConnectError();
    const url = new URL(catalogUrl.pathname + catalogUrl.search, quickBooksApiOrigins[client.environment]);
    for (const [key, value] of Object.entries(api.mapParams?.(params) ?? {})) url.searchParams.set(key, String(value));
    const body = isRead ? undefined : JSON.stringify(api.mapBody!(params));
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = isRead ? admission : deadline;
    const response = await withinIntegrationDeadline(() => fetcher(url.href, {
      method: api.method, redirect: "error", signal, body,
      headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}) },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new QuickBooksConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    }
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (isRead) throw error;
      console.warn("[quickbooks-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
