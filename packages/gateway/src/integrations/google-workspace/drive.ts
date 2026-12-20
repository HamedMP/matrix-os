import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { createDriveContentReader } from "../drive-content.js";
import { buildDriveMultipart } from "../drive-upload.js";
import { GOOGLE_SERVICES } from "../google.js";
import { validateActionParams } from "../parameter-validation.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "./provider-response.js";
import type { GoogleWorkspaceAction } from "./types.js";

export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
const DRIVE_READ_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const DRIVE_ORIGIN = "https://www.googleapis.com";
const DRIVE_RESPONSE_CAP = 1024 * 1024;
const actions = GOOGLE_SERVICES.google_drive!.actions;

export function createGoogleDriveAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (grant, { actionId, params = {}, beforeSend, signal: callerSignal }) => {
    const action = Object.hasOwn(actions, actionId) ? actions[actionId] : undefined;
    if (!action?.directApi || !validateActionParams(action, params).valid) throw new Error("Drive action unavailable");
    if (!grant.scopes.includes(GOOGLE_DRIVE_SCOPE) && !(action.risk === "read" && grant.scopes.includes(DRIVE_READ_SCOPE))) {
      throw new Error("Drive consent required");
    }
    const request = async (target: URL, init: RequestInit, admission: AbortSignal, signal = admission) => {
      if (target.origin !== DRIVE_ORIGIN || target.username || target.password || target.hash) throw new Error("Drive action unavailable");
      if (beforeSend) await withinIntegrationDeadline(beforeSend, admission);
      admission.throwIfAborted();
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${grant.accessToken}`);
      return withinIntegrationDeadline(() => fetcher(target.href, { ...init, headers, redirect: "error", signal }), signal);
    };

    if (actionId === "read_file") {
      const read = createDriveContentReader({ signal: callerSignal,
        request: (_binding, target, signal) => request(target, { method: "GET" }, signal) });
      return { data: await read({ ...params, externalUserId: "matrix", accountId: "selected" }) };
    }

    const api = action.directApi;
    const target = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    for (const [key, value] of Object.entries(api.mapParams?.(params) ?? {})) target.searchParams.set(key, value);
    if (actionId === "share_file") target.searchParams.set("supportsAllDrives", "true");
    const timeout = AbortSignal.timeout(10_000);
    const admission = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
    // Once a mutation reaches Google, await its bounded outcome despite caller cancellation.
    const signal = action.risk === "read" ? admission : timeout;
    const upload = actionId === "upload_file" ? buildDriveMultipart(params) : undefined;
    const body = upload?.body ?? (api.mapBody ? JSON.stringify(api.mapBody(params)) : undefined);
    const response = await request(target, {
      method: api.method, ...(body !== undefined ? { body } : {}),
      headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": upload?.contentType ?? "application/json" } : {}) },
    }, admission, signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      throw Object.assign(new Error("Drive action unavailable"), { status: response.status, headers: response.headers });
    }
    return { data: await readGoogleWorkspaceJson(response, DRIVE_RESPONSE_CAP, signal) };
  };
}
