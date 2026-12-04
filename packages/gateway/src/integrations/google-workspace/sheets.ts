import { appIntegrationReplyBytes, MAX_APP_CAPABILITY_BYTES } from "@matrix-os/contracts";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "./provider-response.js";
import type { GoogleWorkspaceAction } from "./types.js";

export const GOOGLE_SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const serviceId = "google_sheets";
const apiOrigin = "https://sheets.googleapis.com";
const spreadsheetsPath = "/v4/spreadsheets";

class SheetsRequestError extends Error {
  constructor(readonly statusCode = 502, readonly headers?: { "retry-after": string }) {
    super("Integration request unavailable");
  }
}

function providerFailure(response: Response): SheetsRequestError {
  discardGoogleWorkspaceBody(response.body);
  const status = [400, 401, 403, 404, 409, 412, 429].includes(response.status) ? response.status : 502;
  const retryAfter = response.headers.get("retry-after");
  return new SheetsRequestError(status,
    status === 429 && retryAfter && /^\d{1,8}$/.test(retryAfter) ? { "retry-after": retryAfter } : undefined);
}

export function createGoogleSheetsAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, { actionId, params = {}, beforeSend, signal: caller }) => {
    const actions = getService(serviceId)?.actions;
    if (!actions || !Object.hasOwn(actions, actionId)) throw new SheetsRequestError(400);
    const action = actions[actionId]!;
    const api = action.directApi;
    if (!api || !validateActionParams(action, params).valid) throw new SheetsRequestError(400);
    if (!credential.scopes.includes(GOOGLE_SHEETS_SCOPE)) throw new SheetsRequestError(403);

    const target = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    if (target.origin !== apiOrigin || target.username || target.password || target.hash ||
      !(target.pathname === spreadsheetsPath || target.pathname.startsWith(`${spreadsheetsPath}/`))) {
      throw new SheetsRequestError(400);
    }
    for (const [name, value] of Object.entries(api.mapParams?.(params) ?? {})) target.searchParams.set(name, value);

    const headers = new Headers({ Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json" });
    const body = api.mapBody && JSON.stringify(api.mapBody(params));
    if (body !== undefined) {
      if (Buffer.byteLength(body) > MAX_APP_CAPABILITY_BYTES) throw new SheetsRequestError(400);
      headers.set("Content-Type", "application/json");
    }

    const deadline = AbortSignal.timeout(10_000);
    const admission = caller ? AbortSignal.any([caller, deadline]) : deadline;
    // Keep an admitted write running under its provider deadline.
    const signal = action.risk === "read" ? admission : deadline;
    if (beforeSend) await withinIntegrationDeadline(beforeSend, admission);
    const response = await withinIntegrationDeadline(() => {
      admission.throwIfAborted();
      return fetcher(target.href, { method: api.method, headers, body, redirect: "error", signal });
    }, signal);
    if (!response.ok) throw providerFailure(response);

    const data = await readGoogleWorkspaceJson(response, appIntegrationReplyBytes(serviceId, actionId), signal);
    if (data === null || typeof data !== "object" || Array.isArray(data)) throw new SheetsRequestError();
    return { data };
  };
}
