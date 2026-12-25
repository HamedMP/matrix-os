import { appIntegrationReplyBytes, MAX_APP_CAPABILITY_BYTES } from "@matrix-os/contracts";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "./provider-response.js";
import type { GoogleWorkspaceAction, GoogleWorkspaceService } from "./types.js";

class WorkspaceActionError extends Error {
  constructor(readonly statusCode = 502, readonly headers?: { "retry-after": string }) {
    super("Integration request unavailable");
  }
}

function providerFailure(response: Response): WorkspaceActionError {
  discardGoogleWorkspaceBody(response.body);
  const status = [400, 401, 403, 404, 409, 412, 429].includes(response.status) ? response.status : 502;
  const retryAfter = response.headers.get("retry-after");
  return new WorkspaceActionError(status,
    status === 429 && retryAfter && /^\d{1,8}$/.test(retryAfter) ? { "retry-after": retryAfter } : undefined);
}

export function createGoogleWorkspaceJsonAction(options: {
  service: GoogleWorkspaceService;
  scope: string;
  collection: string;
  fetcher?: typeof fetch;
}): GoogleWorkspaceAction {
  const { service, scope, fetcher = fetch } = options;
  const collection = new URL(options.collection);
  return async (credential, { actionId, params = {}, beforeSend, signal: caller }) => {
    const actions = getService(service)?.actions;
    if (!actions || !Object.hasOwn(actions, actionId)) throw new WorkspaceActionError(400);
    const action = actions[actionId]!;
    const api = action.directApi;
    if (!api || !validateActionParams(action, params).valid) throw new WorkspaceActionError(400);
    if (!credential.scopes.includes(scope)) throw new WorkspaceActionError(403);

    const target = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    if (target.origin !== collection.origin || target.username || target.password || target.hash || target.search ||
      !(target.pathname === collection.pathname || target.pathname.startsWith(`${collection.pathname}/`))) {
      throw new WorkspaceActionError(400);
    }

    const headers = new Headers({ Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json" });
    const body = api.mapBody && JSON.stringify(api.mapBody(params));
    if (body !== undefined) {
      if (Buffer.byteLength(body) > MAX_APP_CAPABILITY_BYTES) throw new WorkspaceActionError(400);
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

    const data = await readGoogleWorkspaceJson(response, appIntegrationReplyBytes(service, actionId), signal);
    if (data === null || typeof data !== "object" || Array.isArray(data)) throw new WorkspaceActionError();
    return { data };
  };
}
