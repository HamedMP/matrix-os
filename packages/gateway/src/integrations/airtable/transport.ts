import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";

const apiOrigin = "https://api.airtable.com";
const maxResponseBytes = 4 * 1024 * 1024;
const record = z.looseObject({ id: z.string(), fields: z.record(z.string(), z.unknown()) });
const offset = z.string().max(1024).optional();
const replies = {
  list_bases: z.looseObject({ bases: z.array(z.looseObject({ id: z.string(), name: z.string() })), offset }),
  list_tables: z.looseObject({ tables: z.array(z.looseObject({ id: z.string(), name: z.string() })) }),
  list_records: z.looseObject({ records: z.array(record), offset }),
  create_record: record,
  update_record: record,
} as const;

class AirtableActionError extends Error {
  readonly headers?: Record<string, string>;

  constructor(readonly status = 502, retryAfter?: string | null) {
    super("Integration unavailable");
    if (retryAfter && /^\d{1,5}$/.test(retryAfter)) this.headers = { "retry-after": retryAfter };
  }
}

function supportedAction(actionId: string): actionId is keyof typeof replies {
  return Object.hasOwn(replies, actionId);
}

export function createAirtableAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  const actions = getService("airtable")!.actions;
  return async (credential, { actionId, params = {}, beforeSend, signal: caller }) => {
    if (!supportedAction(actionId)) throw new AirtableActionError(400);
    const action = actions[actionId];
    if (!action?.directApi || !validateActionParams(action, params).valid) throw new AirtableActionError(400);
    const { method, url, mapParams, mapBody } = action.directApi;
    const endpoint = new URL(typeof url === "function" ? url(params) : url);
    if (endpoint.origin !== apiOrigin || !endpoint.pathname.startsWith("/v0/")) throw new AirtableActionError();
    const query = mapParams?.(params);
    if (query) endpoint.search = new URLSearchParams(query).toString();
    const body = mapBody ? JSON.stringify(mapBody(params)) : undefined;

    const timeout = AbortSignal.timeout(10_000);
    const admission = caller ? AbortSignal.any([caller, timeout]) : timeout;
    await withinIntegrationDeadline(async () => beforeSend?.(), admission);
    admission.throwIfAborted();
    const signal = action.risk === "write" ? AbortSignal.timeout(10_000) : admission;
    const response = await withinIntegrationDeadline(() => fetcher(endpoint.href, { method, body, redirect: "error", signal,
      headers: { Authorization: `Bearer ${credential.accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      throw new AirtableActionError(response.status, response.status === 429 ? response.headers.get("retry-after") : undefined);
    }
    const data = await readGoogleWorkspaceJson(response, maxResponseBytes, signal);
    if (!replies[actionId].safeParse(data).success) throw new AirtableActionError();
    return { data };
  };
}
