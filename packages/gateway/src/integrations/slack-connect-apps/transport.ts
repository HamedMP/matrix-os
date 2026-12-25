import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";

const channels = ["channels:read", "groups:read"] as const;
const messageHistory = ["channels:history", "groups:history", "im:history", "mpim:history"] as const;
const scopeByAction = {
  list_channels: channels,
  list_messages: messageHistory,
  list_replies: messageHistory,
  search: ["search:read"],
  send_message: ["chat:write"],
  react: ["reactions:write"],
} as const;
export const SLACK_CONNECT_SCOPES = [...new Set(Object.values(scopeByAction).flat())];
const reply = z.looseObject({ ok: z.boolean() });
const slackErrors = z.object({ error: z.string().max(64) });
const maxRequestBytes = 512 * 1024;
const maxResponseBytes = 4 * 1024 * 1024;
export const slackUserAccessToken = z.string().max(16_384).regex(/^xoxp-[A-Za-z0-9-]+$/);

export class SlackConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function slackConnectDeadline(caller?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

export async function requestSlackConnectJson(fetcher: typeof fetch, url: string, init: RequestInit,
  signal: AbortSignal, maxBytes: number,
) {
  const response = await withinIntegrationDeadline(() => fetcher(url, { ...init, redirect: "error", signal }), signal);
  if (!response.ok) {
    discardGoogleWorkspaceBody(response.body);
    const status = [401, 403, 429].includes(response.status) ? response.status : 502;
    const retryAfter = response.headers.get("Retry-After");
    throw new SlackConnectError(status, status === 429 && retryAfter ? { "retry-after": retryAfter } : undefined);
  }
  const parsed = reply.safeParse(await readGoogleWorkspaceJson(response, maxBytes, signal));
  if (!parsed.success) throw new SlackConnectError();
  return parsed.data;
}

function slackActionFailure(data: unknown): never {
  const parsed = slackErrors.safeParse(data);
  switch (parsed.success ? parsed.data.error : undefined) {
    case "token_expired": case "token_revoked":
      throw new GoogleWorkspaceOAuthError("invalid_grant");
    case "invalid_auth": case "not_authed":
      throw new SlackConnectError(401);
    case "missing_scope": case "not_in_channel": case "not_allowed_token_type": case "no_permission":
      throw new SlackConnectError(403);
    case "channel_not_found": case "message_not_found":
      throw new SlackConnectError(404);
    case "ratelimited":
      throw new SlackConnectError(429);
    default:
      throw new SlackConnectError();
  }
}

function supportedAction(actionId: string): actionId is keyof typeof scopeByAction {
  return Object.hasOwn(scopeByAction, actionId);
}

export function createSlackConnectAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  const actions = getService("slack")!.actions;
  return async (credential, { actionId, params, beforeSend, signal: caller }) => {
    if (!supportedAction(actionId)) throw new SlackConnectError(400);
    const action = actions[actionId];
    if (!action?.directApi || !validateActionParams(action, params).valid) throw new SlackConnectError(400);
    if (!slackUserAccessToken.safeParse(credential.accessToken).success
      || !scopeByAction[actionId].every(scope => credential.scopes.includes(scope))) throw new SlackConnectError(403);
    const { method, url, mapParams, mapBody } = action.directApi;
    if (typeof url !== "string") throw new SlackConnectError();
    const endpoint = new URL(url);
    if (endpoint.origin !== "https://slack.com" || !endpoint.pathname.startsWith("/api/")) throw new SlackConnectError();
    const query = mapParams?.(params ?? {});
    if (query) endpoint.search = new URLSearchParams(query).toString();
    const body = mapBody ? JSON.stringify(mapBody(params ?? {})) : undefined;
    if (body && Buffer.byteLength(body) > maxRequestBytes) throw new SlackConnectError(400);
    const admission = slackConnectDeadline(caller);
    await withinIntegrationDeadline(async () => beforeSend?.(), admission);
    admission.throwIfAborted();
    const signal = action.risk === "write" ? slackConnectDeadline() : admission;
    const data = await requestSlackConnectJson(fetcher, endpoint.href, { method, body,
      headers: { Authorization: `Bearer ${credential.accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    }, signal, maxResponseBytes);
    if (!data.ok) slackActionFailure(data);
    return { data };
  };
}
