import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { JIRA_ACTIONS } from "../missing-managed-actions.js";
import { JIRA_API_ORIGIN, JIRA_READ_SCOPE, JIRA_WRITE_SCOPE } from "./oauth.js";

const sitePath = "/oauth/token/accessible-resources";
const siteId = z.string().regex(/^[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$/);
const sitesReply = z.array(z.looseObject({ id: siteId, scopes: z.array(z.string().max(128)).max(100) })).max(100);
const responseCap = 1024 * 1024;

export class JiraConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

function jiraEndpoint(value: string) {
  const url = new URL(value);
  if (url.origin !== JIRA_API_ORIGIN || url.username || url.password || url.hash
    || (url.pathname !== sitePath && !/^\/ex\/jira\/[0-9A-Fa-f-]{36}\/rest\/api\/3\//.test(url.pathname))) {
    throw new JiraConnectError();
  }
  return url;
}

export function createJiraConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  return async (credential, input) => {
    const action = Object.hasOwn(JIRA_ACTIONS, input.actionId) ? JIRA_ACTIONS[input.actionId] : undefined;
    const params = action?.paramsSchema?.safeParse(input.params ?? {});
    if (!action?.directApi || !params?.success) throw new JiraConnectError();
    const api = action.directApi;
    const scope = action.risk === "read" ? JIRA_READ_SCOPE : JIRA_WRITE_SCOPE;
    if (!credential.scopes.includes(scope)) throw new JiraConnectError(403);
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    const request = async (target: URL, method: string, signal: AbortSignal, body?: string) => {
      const response = await withinIntegrationDeadline(() => fetcher(target.href, { method, signal, redirect: "error",
        headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        ...(body !== undefined ? { body } : {}),
      }), signal);
      if (response.ok) return response;
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new JiraConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    };

    await input.beforeSend?.();
    const sitesResponse = await request(jiraEndpoint(JIRA_API_ORIGIN + sitePath), "GET", admission);
    const sites = sitesReply.safeParse(await readGoogleWorkspaceJson(sitesResponse, responseCap, admission));
    if (!sites.success) throw new JiraConnectError();
    if (input.actionId === "list_sites") return { data: sites.data };

    const fields = params.data as Record<string, unknown>;
    const cloudId = siteId.parse(fields.cloudId).toLowerCase();
    if (!sites.data.some(site => site.id.toLowerCase() === cloudId && site.scopes.includes(scope))) {
      throw new JiraConnectError(403);
    }
    const target = jiraEndpoint(typeof api.url === "string" ? api.url : api.url({ ...fields, cloudId }));
    const query = api.mapParams?.(fields);
    if (query) target.search = new URLSearchParams(query).toString();
    const body = api.mapBody ? JSON.stringify(api.mapBody(fields)) : undefined;
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = action.risk === "read" ? admission : deadline;
    const response = await request(target, api.method, signal, body);
    if (response.status === 204) return { data: { ok: true } };
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (action.risk === "read") throw error;
      console.warn("[jira-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}
