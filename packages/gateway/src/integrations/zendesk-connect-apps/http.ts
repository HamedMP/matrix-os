import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { createPinnedCustomMcpLookup } from "../custom-mcp/pinned-lookup.js";
import { validateCustomMcpUrl } from "../custom-mcp/security.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { zendeskOrigin } from "./tenant.js";

export class ZendeskConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function zendeskDeadline(caller?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

export async function zendeskRequest(url: URL, input: {
  method: "GET" | "POST" | "PUT" | "DELETE";
  signal: AbortSignal;
  admission?: AbortSignal;
  accessToken?: string;
  body?: string;
  beforeSend?: () => Promise<void>;
}): Promise<Response> {
  const tenant = /^([a-z0-9-]+)\.zendesk\.com$/.exec(url.hostname)?.[1];
  if (!tenant || url.origin !== zendeskOrigin(tenant) || url.username || url.password || url.hash) {
    throw new GoogleWorkspaceOAuthError();
  }
  const admission = input.admission ?? input.signal;
  const target = await withinIntegrationDeadline(() => validateCustomMcpUrl(url.href), admission);
  await input.beforeSend?.();
  admission.throwIfAborted();

  return withinIntegrationDeadline(() => new Promise<Response>((resolve, reject) => {
    const req = httpsRequest(target.url, {
      method: input.method,
      headers: {
        Accept: "application/json",
        ...(input.accessToken ? { Authorization: `Bearer ${input.accessToken}` } : {}),
        ...(input.body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(input.body) } : {}),
      },
      lookup: createPinnedCustomMcpLookup(target),
      servername: target.url.hostname,
      agent: false,
      signal: input.signal,
    }, incoming => {
      const status = incoming.statusCode ?? 502;
      if (status < 200 || status > 599 || (status >= 300 && status < 400)) {
        incoming.destroy();
        reject(new ZendeskConnectError());
        return;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (typeof value === "string") headers.set(name, value);
      }
      const body = status !== 204 && status !== 205 ? Readable.toWeb(incoming) as ReadableStream<Uint8Array> : null;
      if (!body) incoming.destroy();
      resolve(new Response(body, { status, headers }));
    });
    req.on("error", reject);
    req.end(input.body);
  }), input.signal);
}
