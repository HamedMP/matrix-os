import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { getAction } from "../registry.js";
import { CLICKUP_API_ORIGIN, ClickUpConnectError, requireClickUpSuccess } from "./http.js";

const permittedActions = ["list_workspaces", "get_task", "create_task", "update_task"];
const responseCap = 1024 * 1024;

export function createClickUpConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, input) => {
    const action = permittedActions.includes(input.actionId) ? getAction("clickup", input.actionId) : undefined;
    const params = action?.paramsSchema?.safeParse(input.params ?? {});
    if (!action?.directApi || !params?.success) throw new ClickUpConnectError();
    const api = action.directApi;
    const fields = params.data as Record<string, unknown>;
    const url = new URL(typeof api.url === "string" ? api.url : api.url(fields));
    if (url.origin !== CLICKUP_API_ORIGIN || url.username || url.password || url.hash
      || !url.pathname.startsWith("/api/v2/")) throw new ClickUpConnectError();

    const body = api.mapBody ? JSON.stringify(api.mapBody(fields)) : undefined;
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    await input.beforeSend?.();
    admission.throwIfAborted();

    // Once a task write starts, keep its receipt even if the caller disconnects.
    const signal = action.risk === "read" ? admission : deadline;
    const response = await withinIntegrationDeadline(() => fetcher(url.href, {
      method: api.method, redirect: "error", signal,
      headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body } : {}),
    }), signal);
    await requireClickUpSuccess(response, signal);
    if (response.status === 204) return { data: { ok: true } };
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (action.risk === "read") throw error;
      console.warn("[clickup-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
