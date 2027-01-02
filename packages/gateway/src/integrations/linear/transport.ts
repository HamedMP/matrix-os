import { z } from "zod/v4";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { validateActionParams } from "../parameter-validation.js";
import { getService } from "../registry.js";

const endpoint = "https://api.linear.app/graphql";
const maxRequestBytes = 512 * 1024;
const maxResponseBytes = 4 * 1024 * 1024;
const reply = z.looseObject({ data: z.record(z.string(), z.unknown()), errors: z.array(z.unknown()).max(0).optional() });

class LinearRequestError extends Error {
  constructor(readonly status = 502) {
    super("Integration unavailable");
  }
}

export function linearDeadline(caller?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

export async function requestLinearGraphql(fetcher: typeof fetch, token: string, payload: unknown, signal: AbortSignal) {
  const body = JSON.stringify(payload);
  if (!body || Buffer.byteLength(body) > maxRequestBytes) throw new LinearRequestError(400);
  const response = await withinIntegrationDeadline(() => fetcher(endpoint, {
    method: "POST", redirect: "error", signal, body,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  }), signal);
  if (!response.ok) {
    discardGoogleWorkspaceBody(response.body);
    throw new LinearRequestError([401, 403, 429].includes(response.status) ? response.status : 502);
  }
  const parsed = reply.safeParse(await readGoogleWorkspaceJson(response, maxResponseBytes, signal));
  if (!parsed.success) throw new LinearRequestError();
  return parsed.data;
}

export function createLinearAction({ fetcher = fetch }: { fetcher?: typeof fetch } = {}): GoogleWorkspaceAction {
  const actions = getService("linear")!.actions;
  return async (credential, { actionId, params, beforeSend, signal: caller }) => {
    const action = Object.hasOwn(actions, actionId) ? actions[actionId] : undefined;
    if (!action?.directApi?.mapBody || !validateActionParams(action, params).valid) throw new LinearRequestError(400);
    if (!credential.scopes.includes("read") || (action.risk === "write" && !credential.scopes.includes("write"))) {
      throw new LinearRequestError(403);
    }
    const admission = linearDeadline(caller);
    await withinIntegrationDeadline(async () => beforeSend?.(), admission);
    admission.throwIfAborted();
    const signal = action.risk === "write" ? linearDeadline() : admission;
    const data = await requestLinearGraphql(fetcher, credential.accessToken, action.directApi.mapBody(params ?? {}), signal);
    if (action.risk === "write" && !Object.values(data.data).some(result =>
      result && typeof result === "object" && "success" in result && result.success === true
    )) throw new LinearRequestError();
    return { data };
  };
}
