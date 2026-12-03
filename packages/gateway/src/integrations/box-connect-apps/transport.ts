import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { FILE_COMMUNICATION_WRITE_ACTIONS } from "../file-communication-writes.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { OAUTH_SERVICE_REGISTRY } from "../registry-oauth.js";
import { BOX_API_ORIGIN, BOX_CONNECT_SCOPE } from "./oauth.js";

const actions = { ...OAUTH_SERVICE_REGISTRY.box.actions, ...FILE_COMMUNICATION_WRITE_ACTIONS.box };
const endpoints = {
  list_files: { method: "GET", path: /^\/2\.0\/folders\/0\/items$/ },
  get_file: { method: "GET", path: /^\/2\.0\/files\/[A-Za-z0-9_!%:-]+$/ },
  create_folder: { method: "POST", path: /^\/2\.0\/folders$/ },
} as const;
const responseCap = 1024 * 1024;

export class BoxConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function createBoxConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, input) => {
    if (!Object.hasOwn(endpoints, input.actionId)) throw new BoxConnectError();
    const endpoint = endpoints[input.actionId as keyof typeof endpoints];
    const action = actions[input.actionId];
    const api = action?.directApi;
    const parsed = action?.paramsSchema?.safeParse(input.params ?? {});
    if (api?.method !== endpoint.method || !parsed?.success) throw new BoxConnectError();
    if (!credential.scopes.includes(BOX_CONNECT_SCOPE)) throw new BoxConnectError(403);
    const params = parsed.data as Record<string, unknown>;
    const url = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    if (url.origin !== BOX_API_ORIGIN || !endpoint.path.test(url.pathname) || url.username || url.password || url.hash) {
      throw new BoxConnectError();
    }
    for (const [key, value] of Object.entries(api.mapParams?.(params) ?? {})) {
      url.searchParams.set(key, String(value));
    }
    const isRead = action.risk === "read";
    const body = api.mapBody ? JSON.stringify(api.mapBody(params)) : undefined;
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    admission.throwIfAborted();
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = isRead ? admission : deadline;
    const response = await withinIntegrationDeadline(() => fetcher(url.href, {
      method: endpoint.method, signal, redirect: "error", body,
      headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}) },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new BoxConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    }
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (isRead) throw error;
      console.warn("[box-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
