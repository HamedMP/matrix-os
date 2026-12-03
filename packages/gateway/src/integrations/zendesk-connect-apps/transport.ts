import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { CATALOG_SERVICE_REGISTRY } from "../registry-catalog.js";
import { ZendeskConnectError, zendeskDeadline, zendeskRequest } from "./http.js";
import { ZENDESK_READ_SCOPE, ZENDESK_WRITE_SCOPE } from "./oauth.js";
import { zendeskOrigin, zendeskTenantOf } from "./tenant.js";

const actions = CATALOG_SERVICE_REGISTRY.zendesk.actions;
const responseCap = 1024 * 1024;
export const isZendeskReadAction = (actionId: string) => Object.hasOwn(actions, actionId) && actions[actionId]?.risk === "read";

export const zendeskConnectAction: GoogleWorkspaceAction = async (credential, input) => {
  const tenant = zendeskTenantOf(credential.subject);
  if (!tenant) throw new GoogleWorkspaceOAuthError("consent_required");
  if (!Object.hasOwn(actions, input.actionId)) throw new ZendeskConnectError();
  const action = actions[input.actionId];
  const api = action?.directApi;
  const parsed = action?.paramsSchema?.safeParse(input.params ?? {});
  if (!api || (api.method !== "GET" && api.method !== "PUT") || !parsed?.success) throw new ZendeskConnectError();

  const isRead = action.risk === "read";
  if (!credential.scopes.includes(isRead ? ZENDESK_READ_SCOPE : ZENDESK_WRITE_SCOPE)) throw new ZendeskConnectError(403);
  const params = parsed.data as Record<string, unknown>;
  const path = typeof api.url === "function" ? api.url(params) : api.url;
  if (!path.startsWith("/api/v2/tickets") || path.startsWith("//")) throw new ZendeskConnectError();
  const url = new URL(path, zendeskOrigin(tenant));
  if (api.mapParams) url.search = new URLSearchParams(api.mapParams(params)).toString();
  const body = api.mapBody ? JSON.stringify(api.mapBody(params)) : undefined;
  const deadline = zendeskDeadline();
  const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
  const signal = isRead ? admission : deadline;
  const response = await zendeskRequest(url, {
    method: api.method, accessToken: credential.accessToken, body, signal, admission, beforeSend: input.beforeSend,
  });
  if (!response.ok) {
    discardGoogleWorkspaceBody(response.body);
    if (response.status === 401) throw new GoogleWorkspaceOAuthError("access_rejected");
    const retryAfter = response.headers.get("retry-after");
    throw new ZendeskConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
  }
  try {
    return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
  } catch (error: unknown) {
    if (isRead) throw error;
    console.warn("[zendesk-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
    return { data: { status: "completed", resultWithheld: true } };
  }
};
