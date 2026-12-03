import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";

export const ASANA_ORIGIN = "https://app.asana.com";
const scopeByAction = {
  list_workspaces: "workspaces:read",
  list_projects: "projects:read",
  list_tasks: "tasks:read",
  create_task: "tasks:write",
  update_task: "tasks:write",
} as const;
export const ASANA_CONNECT_SCOPES = ["workspaces:read", "projects:read", "tasks:read", "tasks:write"] as const;
const actionResponseCap = 4 * 1024 * 1024;

export function asanaDeadline(caller?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

class AsanaActionError extends Error {
  constructor(readonly status: number, readonly headers?: { "retry-after": string }) {
    super("Integration unavailable");
  }
}

function supportedAction(actionId: string): actionId is keyof typeof scopeByAction {
  return Object.hasOwn(scopeByAction, actionId);
}

export function createAsanaConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  const actions = getService("asana")!.actions;
  return async (credential, { actionId, params = {}, beforeSend, signal: caller }) => {
    if (!supportedAction(actionId)) throw new AsanaActionError(400);
    const action = actions[actionId];
    if (!action?.directApi || !validateActionParams(action, params).valid) throw new AsanaActionError(400);
    if (!credential.scopes.includes(scopeByAction[actionId])) throw new GoogleWorkspaceOAuthError("consent_required");

    const { method, url, mapParams, mapBody } = action.directApi;
    const endpoint = new URL(typeof url === "function" ? url(params) : url);
    if (endpoint.origin !== ASANA_ORIGIN || !endpoint.pathname.startsWith("/api/1.0/") || endpoint.username || endpoint.password) {
      throw new AsanaActionError(502);
    }
    const query = mapParams?.(params);
    if (query) endpoint.search = new URLSearchParams(query).toString();
    const body = mapBody ? JSON.stringify(mapBody(params)) : undefined;

    const admission = asanaDeadline(caller);
    await withinIntegrationDeadline(async () => beforeSend?.(), admission);
    admission.throwIfAborted();
    const isWrite = action.risk === "write";
    const signal = isWrite ? asanaDeadline() : admission;
    const response = await withinIntegrationDeadline(() => fetcher(endpoint.href, { method, body,
      headers: { Authorization: "Bearer " + credential.accessToken, Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}) },
      redirect: "error", signal,
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new AsanaActionError(response.status, retryAfter && /^\d{1,8}$/.test(retryAfter) ? { "retry-after": retryAfter } : undefined);
    }
    try {
      return { data: await readGoogleWorkspaceJson(response, actionResponseCap, signal) };
    } catch (error: unknown) {
      if (!isWrite) throw error;
      // A successful HTTP status confirms the write even if its response body is unavailable.
      console.warn("[asana-connect] Could not read confirmed write receipt", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
