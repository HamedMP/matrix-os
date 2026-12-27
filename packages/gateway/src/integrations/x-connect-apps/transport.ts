import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { validateActionParams } from "../parameter-validation.js";
import { X_SERVICE_REGISTRY } from "../registry-x.js";
import { X_API_ORIGIN, X_READ_SCOPES, X_WRITE_SCOPE, xProfileSubject } from "./oauth.js";

const actions = X_SERVICE_REGISTRY.twitter!.actions;
const responseCap = 1024 * 1024;

export class XConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function createXConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, input) => {
    if (!Object.hasOwn(actions, input.actionId)) throw new XConnectError();
    const action = actions[input.actionId]!;
    const api = action.directApi;
    const params = input.params ?? {};
    if (!api || !validateActionParams(action, params).valid) throw new XConnectError();
    const isRead = action.risk === "read";
    if (!X_READ_SCOPES.every(scope => credential.scopes.includes(scope)) || (!isRead && !credential.scopes.includes(X_WRITE_SCOPE))) {
      throw new XConnectError(403);
    }
    const url = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    if (url.origin !== X_API_ORIGIN || (isRead ? api.method !== "GET" : api.method !== "POST" || !api.mapBody)) {
      throw new XConnectError();
    }
    url.search = new URLSearchParams(api.mapParams?.(params)).toString();
    const body = api.mapBody ? JSON.stringify(api.mapBody(params)) : undefined;
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = isRead ? admission : deadline;
    const response = await withinIntegrationDeadline(() => fetcher(url.href, {
      method: api.method, signal, redirect: "error", body,
      headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new XConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    }
    try {
      const data = await readGoogleWorkspaceJson(response, responseCap, signal);
      if (input.actionId === "get_authenticated_user" && xProfileSubject(data) !== credential.subject) {
        throw new GoogleWorkspaceOAuthError("invalid_grant");
      }
      return { data };
    } catch (error: unknown) {
      if (isRead) throw error;
      console.warn("[x-connect] Completed post response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
