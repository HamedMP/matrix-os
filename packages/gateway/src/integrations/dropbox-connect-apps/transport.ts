import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { FILE_COMMUNICATION_WRITE_ACTIONS } from "../file-communication-writes.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { OAUTH_SERVICE_REGISTRY } from "../registry-oauth.js";
import { DROPBOX_API_ORIGIN, DROPBOX_READ_SCOPE, DROPBOX_WRITE_SCOPE } from "./oauth.js";

const actions = { ...OAUTH_SERVICE_REGISTRY.dropbox.actions, ...FILE_COMMUNICATION_WRITE_ACTIONS.dropbox };
const endpoints = {
  list_files: DROPBOX_API_ORIGIN + "/2/files/list_folder",
  list_files_continue: DROPBOX_API_ORIGIN + "/2/files/list_folder/continue",
  create_folder: DROPBOX_API_ORIGIN + "/2/files/create_folder_v2",
} as const;
const authError = z.object({ error: z.object({ ".tag": z.string().max(80) }) });
const responseCap = 1024 * 1024;

export class DropboxConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function createDropboxConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, input) => {
    if (!Object.hasOwn(endpoints, input.actionId)) throw new DropboxConnectError();
    const path = endpoints[input.actionId as keyof typeof endpoints];
    const action = actions[input.actionId];
    const api = action?.directApi;
    const params = action?.paramsSchema?.safeParse(input.params ?? {});
    if (api?.url !== path || api.method !== "POST" || !api.mapBody || !params?.success) throw new DropboxConnectError();
    const isRead = action.risk === "read";
    const scope = isRead ? DROPBOX_READ_SCOPE : DROPBOX_WRITE_SCOPE;
    if (!credential.scopes.includes(scope)) throw new DropboxConnectError(403);
    const body = JSON.stringify(api.mapBody(params.data as Record<string, unknown>));
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = isRead ? admission : deadline;
    const response = await withinIntegrationDeadline(() => fetcher(path, {
      method: "POST", signal, redirect: "error", body,
      headers: { Authorization: `Bearer ${credential.accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
    }), signal);
    if (!response.ok) {
      if (response.status === 401) {
        const error = authError.safeParse(await readGoogleWorkspaceJson(response, 8192, signal));
        const tag = error.success ? error.data.error[".tag"] : undefined;
        if (tag === "invalid_access_token" || tag === "expired_access_token") throw new GoogleWorkspaceOAuthError("invalid_grant");
        if (tag === "missing_scope") throw new DropboxConnectError(403);
      } else {
        discardGoogleWorkspaceBody(response.body);
      }
      const retryAfter = response.headers.get("retry-after");
      throw new DropboxConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    }
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (isRead) throw error;
      console.warn("[dropbox-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
