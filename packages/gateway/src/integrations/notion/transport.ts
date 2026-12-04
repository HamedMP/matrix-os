import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";

const apiOrigin = "https://api.notion.com";
const maxRequestBytes = 500 * 1024;
const maxResponseBytes = 4 * 1024 * 1024;
const objectId = /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const objectByAction = {
  list_block_children: "list",
  search: "list",
  get_page: "page",
  query_database: "list",
  create_page: "page",
  update_page: "page",
  append_blocks: "list",
} as const;
const providerReply = z.looseObject({ object: z.enum(["list", "page"]) });

class NotionActionError extends Error {
  readonly headers?: Record<string, string>;

  constructor(readonly status = 502, retryAfter?: string | null) {
    super("Integration unavailable");
    if (retryAfter && /^\d{1,5}$/.test(retryAfter)) this.headers = { "retry-after": retryAfter };
  }
}

function supportedAction(actionId: string): actionId is keyof typeof objectByAction {
  return Object.hasOwn(objectByAction, actionId);
}

export function createNotionAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  const actions = getService("notion")!.actions;
  return async (credential, { actionId, params = {}, beforeSend, signal: caller }) => {
    if (!supportedAction(actionId)) throw new NotionActionError(400);
    const action = actions[actionId];
    if (!action?.directApi || !validateActionParams(action, params).valid) throw new NotionActionError(400);
    if (["pageId", "blockId", "databaseId"].some(key => params[key] !== undefined && !objectId.test(String(params[key])))) {
      throw new NotionActionError(400);
    }
    const { method, url, mapParams, mapBody, staticHeaders } = action.directApi;
    const endpoint = new URL(typeof url === "function" ? url(params) : url);
    if (endpoint.origin !== apiOrigin || !endpoint.pathname.startsWith("/v1/")) throw new NotionActionError();
    const query = mapParams?.(params);
    if (query) endpoint.search = new URLSearchParams(query).toString();
    const body = mapBody ? JSON.stringify(mapBody(params)) : undefined;
    if (body && Buffer.byteLength(body) > maxRequestBytes) throw new NotionActionError(400);

    const deadline = AbortSignal.timeout(10_000);
    const admission = caller ? AbortSignal.any([deadline, caller]) : deadline;
    await withinIntegrationDeadline(async () => beforeSend?.(), admission);
    admission.throwIfAborted();
    const signal = action.risk === "write" ? AbortSignal.timeout(10_000) : admission;
    const response = await withinIntegrationDeadline(() => fetcher(endpoint.href, { method, body, redirect: "error", signal,
      headers: { ...staticHeaders, Authorization: `Bearer ${credential.accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      throw new NotionActionError(response.status, response.status === 429 ? response.headers.get("retry-after") : undefined);
    }
    const data = providerReply.safeParse(await readGoogleWorkspaceJson(response, maxResponseBytes, signal));
    if (!data.success || data.data.object !== objectByAction[actionId]) throw new NotionActionError();
    return { data: data.data };
  };
}
