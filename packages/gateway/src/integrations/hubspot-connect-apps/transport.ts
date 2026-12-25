import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { OAUTH_SERVICE_REGISTRY } from "../registry-oauth.js";
import { TASK_CRM_WRITE_ACTIONS } from "../task-crm-writes.js";
import { HUBSPOT_EMAIL_ACTIVITY_SCOPE, isHubSpotGrant } from "./oauth.js";

const actions = { ...OAUTH_SERVICE_REGISTRY.hubspot.actions, ...TASK_CRM_WRITE_ACTIONS.hubspot };
const crmOrigin = "https://api.hubapi.com";
const crmActionPath = /^\/crm\/v3\/objects\/(contacts|companies|deals|notes|calls|emails|meetings|tasks)(\/\d{1,32})?$/;
const responseCap = 1024 * 1024;

export class HubSpotConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

// HubSpot can return its base64 page marker with URL-escaped padding. URLSearchParams encodes it for transport.
function hubspotCursor(after: string) {
  return /^[\w+\/=-]*(?:%(?:2B|2F|3D)[\w+\/=-]*)+$/i.test(after) ? decodeURIComponent(after) : after;
}

export function createHubSpotConnectAction({ clientId, fetcher = fetch }: { clientId: string; fetcher?: typeof fetch }): GoogleWorkspaceAction {
  return async (credential, input) => {
    if (!isHubSpotGrant(credential, clientId)) throw new GoogleWorkspaceOAuthError("consent_required");
    const action = Object.hasOwn(actions, input.actionId) ? actions[input.actionId] : undefined;
    const api = action?.directApi;
    const parsed = action?.paramsSchema?.safeParse(input.params ?? {});
    if (!action || !api || !parsed?.success) throw new HubSpotConnectError();
    const params = parsed.data as Record<string, unknown>;
    const raw = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    const path = crmActionPath.exec(raw.pathname);
    if (!path?.[1] || raw.origin !== crmOrigin || raw.username || raw.password || raw.search || raw.hash) throw new HubSpotConnectError();
    const resource = path[1];
    const id = path[2] ?? "";
    const read = action.risk === "read";
    if (read ? api.method !== "GET" : !api.mapBody || (api.method !== "POST" && api.method !== "PATCH")) throw new HubSpotConnectError();
    const scopeResource = ["contacts", "companies", "deals"].includes(resource) ? resource : "contacts";
    if (!credential.scopes.includes(`crm.objects.${scopeResource}.${read ? "read" : "write"}`)
      || (resource === "emails" && !credential.scopes.includes(HUBSPOT_EMAIL_ACTIVITY_SCOPE))) throw new HubSpotConnectError(403);
    const url = new URL(`/crm/objects/2026-09/${resource}${id}`, crmOrigin);
    Object.entries(api.mapParams?.(params) ?? {}).forEach(([name, value]) => {
      url.searchParams.set(name, name === "after" ? hubspotCursor(value) : value);
    });
    const body = api.mapBody ? JSON.stringify(api.mapBody(params)) : undefined;
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = read ? admission : deadline;
    const response = await withinIntegrationDeadline(() => fetcher(url.href, { method: api.method, signal, redirect: "error", body,
      headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new HubSpotConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    }
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (read) throw error;
      console.warn("[hubspot-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
