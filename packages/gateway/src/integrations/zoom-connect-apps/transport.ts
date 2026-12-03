import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { FILE_COMMUNICATION_WRITE_ACTIONS } from "../file-communication-writes.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { OAUTH_SERVICE_REGISTRY } from "../registry-oauth.js";
import { ZOOM_API_ORIGIN } from "./oauth.js";

const actions = { ...OAUTH_SERVICE_REGISTRY.zoom.actions, ...FILE_COMMUNICATION_WRITE_ACTIONS.zoom };
const scopes: Record<string, string> = {
  list_meetings: "meeting:read:list_meetings",
  get_meeting: "meeting:read:meeting",
  create_meeting: "meeting:write:meeting",
};
const responseCap = 1024 * 1024;

export class ZoomConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function createZoomConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, input) => {
    if (!Object.hasOwn(scopes, input.actionId)) throw new ZoomConnectError();
    if (!credential.scopes.includes(scopes[input.actionId]!)) throw new ZoomConnectError(403);
    const action = actions[input.actionId];
    const api = action?.directApi;
    const parsed = action?.paramsSchema?.safeParse(input.params ?? {});
    if (!api || !parsed?.success) throw new ZoomConnectError();
    const params = parsed.data as Record<string, unknown>;
    const url = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    if (url.origin !== ZOOM_API_ORIGIN || url.username || url.password || url.search || url.hash) throw new ZoomConnectError();
    const isRead = action.risk === "read";
    if (api.method !== (isRead ? "GET" : "POST") || (input.actionId === "get_meeting"
      ? !/^\/v2\/meetings\/[A-Za-z0-9_!%:-]+$/.test(url.pathname)
      : url.pathname !== "/v2/users/me/meetings")) throw new ZoomConnectError();
    for (const [key, value] of Object.entries(api.mapParams?.(params) ?? {})) url.searchParams.set(key, String(value));
    const body = isRead ? undefined : JSON.stringify(api.mapBody?.(params));
    if (!isRead && body === undefined) throw new ZoomConnectError();
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = isRead ? admission : deadline;
    const response = await withinIntegrationDeadline(() => fetcher(url.href, { method: api.method, redirect: "error", signal,
      headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body,
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new ZoomConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    }
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (isRead) throw error;
      console.warn("[zoom-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
