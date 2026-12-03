import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { FILE_COMMUNICATION_WRITE_ACTIONS } from "../file-communication-writes.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { CATALOG_SERVICE_REGISTRY } from "../registry-catalog.js";
import { intercomDeadline, intercomHeaders, INTERCOM_CONTACTS_READ, INTERCOM_CONTACTS_WRITE, INTERCOM_CONVERSATIONS_READ } from "./oauth.js";
import { intercomRegionFor, intercomRegions } from "./regions.js";

const actions = { ...CATALOG_SERVICE_REGISTRY.intercom.actions, ...FILE_COMMUNICATION_WRITE_ACTIONS.intercom };
const authorizedPath = /^\/(?:contacts(?:\/[A-Za-z0-9_-]+)?|conversations(?:\/\d+)?)$/;
const responseCap = 1024 * 1024;

export class IntercomConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function createIntercomConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, input) => {
    const region = intercomRegionFor(credential.subject);
    if (!region || "expiresAt" in credential) throw new GoogleWorkspaceOAuthError("consent_required");
    if (!Object.hasOwn(actions, input.actionId)) throw new IntercomConnectError();
    const action = actions[input.actionId];
    const api = action?.directApi;
    const validated = action?.paramsSchema?.safeParse(input.params ?? {});
    if (!api || !validated?.success || (api.method !== "GET" && api.method !== "POST" && api.method !== "PUT")) {
      throw new IntercomConnectError();
    }
    const params = validated.data as Record<string, unknown>;
    const target = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    if (target.origin !== intercomRegions.US.apiOrigin || target.search || target.hash || target.username || target.password
      || !authorizedPath.test(target.pathname)) throw new IntercomConnectError();
    const isRead = action.risk === "read";
    const scope = !isRead ? INTERCOM_CONTACTS_WRITE : target.pathname.startsWith("/contacts") ? INTERCOM_CONTACTS_READ : INTERCOM_CONVERSATIONS_READ;
    if (!credential.scopes.includes(scope)) throw new IntercomConnectError(403);
    const url = new URL(target.pathname, intercomRegions[region].apiOrigin);
    if (api.mapParams) url.search = new URLSearchParams(api.mapParams(params)).toString();
    const body = api.mapBody ? JSON.stringify(api.mapBody(params)) : undefined;
    const deadline = intercomDeadline();
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = isRead ? admission : deadline;
    const response = await withinIntegrationDeadline(() => fetcher(url.href, {
      method: api.method, redirect: "error", signal, body,
      headers: { ...intercomHeaders(credential.accessToken), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new IntercomConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    }
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (isRead) throw error;
      console.warn("[intercom-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
