import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { TODOIST_ACTIONS } from "../registry-oauth.js";
import { TODOIST_API_ORIGIN, TODOIST_READ_SCOPE, TODOIST_WRITE_SCOPE } from "./oauth.js";

export class TodoistConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function createTodoistConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, input) => {
    const action = Object.hasOwn(TODOIST_ACTIONS, input.actionId) ? TODOIST_ACTIONS[input.actionId] : undefined;
    const params = action?.paramsSchema?.safeParse(input.params ?? {});
    if (!action?.directApi || !params?.success) throw new TodoistConnectError(400);
    const read = action.risk === "read";
    if (!(credential.scopes.includes(TODOIST_WRITE_SCOPE) || (read && credential.scopes.includes(TODOIST_READ_SCOPE)))) {
      throw new TodoistConnectError(403);
    }
    const api = action.directApi;
    const fields = params.data as Record<string, unknown>;
    const target = new URL(typeof api.url === "string" ? api.url : api.url(fields));
    if (target.origin !== TODOIST_API_ORIGIN || target.username || target.password || target.hash
      || !/^\/api\/v1\/(?:projects|tasks(?:\/[A-Za-z0-9_-]{1,128}(?:\/close)?)?)$/.test(target.pathname)) {
      throw new TodoistConnectError();
    }
    const query = api.mapParams?.(fields);
    if (query) target.search = new URLSearchParams(query).toString();
    const body = api.mapBody ? JSON.stringify(api.mapBody(fields)) : undefined;
    const timeout = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([timeout, input.signal]) : timeout;
    await input.beforeSend?.();
    admission.throwIfAborted();

    // Keep an admitted write running if the caller disconnects after dispatch.
    const signal = read ? admission : timeout;
    const response = await withinIntegrationDeadline(() => fetcher(target.href, {
      method: api.method, redirect: "error", signal,
      headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body } : {}),
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new TodoistConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    }
    if (response.status === 204) return { data: { ok: true } };
    try {
      return { data: await readGoogleWorkspaceJson(response, 1024 * 1024, signal) };
    } catch (error: unknown) {
      if (read) throw error;
      console.warn("[todoist-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
