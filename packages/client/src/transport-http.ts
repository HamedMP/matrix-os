import { MatrixClientError, errorFromServerCode } from "./errors.js";
import { callTimeout, type CallOptions, type ClientTransport } from "./transport.js";
import type { ConnectionMonitor } from "./connection.js";

export type ClientAuth =
  /** Same-origin browser session (cookies). */
  | { kind: "session" }
  /** A bearer the caller already holds: a session JWT, or a token-exchanged access JWT. */
  | { kind: "bearer"; token: string | (() => Promise<string>) };

export interface HttpTransportOptions {
  /** Server origin (and optional path prefix such as `/vm/<handle>`). Empty string means same origin. */
  baseUrl: string;
  auth: ClientAuth;
  fetch?: typeof fetch;
  connection?: ConnectionMonitor;
}

const MAX_REPLY_CHARS = 8 * 1024 * 1024;

/** Appends `path` to the base's path and keeps the base's query, such as `/vm/alice?runtime=build`. */
export function joinUrl(base: string, path: string): string {
  const queryAt = base.indexOf("?");
  const head = queryAt === -1 ? base : base.slice(0, queryAt);
  const query = queryAt === -1 ? "" : base.slice(queryAt);
  return `${head.replace(/\/+$/, "")}${path}${query}`;
}

/** `POST <baseUrl>/api/v1/<operation>` with a deadline and the caller's signal. */
export function httpTransport(options: HttpTransportOptions): ClientTransport {
  // Bound so a browser `fetch` keeps its `this`; every call below carries the deadline signal.
  const fetcher: typeof fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  return {
    async call(operation: string, input: unknown, callOptions: CallOptions = {}) {
      const timeoutMs = callTimeout(callOptions.timeoutMs);
      const deadline = AbortSignal.timeout(timeoutMs);
      const signal = callOptions.signal ? AbortSignal.any([callOptions.signal, deadline]) : deadline;
      const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
      if (options.auth.kind === "bearer") {
        const token = typeof options.auth.token === "string" ? options.auth.token : await options.auth.token();
        headers.authorization = `Bearer ${token}`;
      }
      let response: Response;
      try {
        response = await fetcher(joinUrl(options.baseUrl, `/api/v1/${encodeURIComponent(operation)}`), {
          method: "POST", headers, body: JSON.stringify(input ?? {}), signal,
          credentials: options.auth.kind === "session" ? "include" : "omit",
        });
      } catch (error: unknown) {
        if (callOptions.signal?.aborted) throw callOptions.signal.reason ?? error;
        if (deadline.aborted) throw new MatrixClientError("timeout");
        options.connection?.markLost();
        throw new MatrixClientError("offline");
      }
      options.connection?.markAlive();
      if (response.status === 401) throw new MatrixClientError("unauthorized");
      let body: unknown;
      try {
        const text = await response.text();
        if (text.length > MAX_REPLY_CHARS) throw new MatrixClientError("too_large");
        body = JSON.parse(text);
      } catch (error: unknown) {
        if (error instanceof MatrixClientError) throw error;
        if (deadline.aborted) throw new MatrixClientError("timeout");
        // A 404 that isn't an API reply: this computer's release has no /api/v1 yet (spec 2773 E15).
        throw new MatrixClientError(response.status === 404 ? "update_required" : "unavailable");
      }
      if (typeof body !== "object" || body === null || !("ok" in body)) {
        throw new MatrixClientError(response.status === 404 ? "update_required" : "unavailable");
      }
      if (body.ok === true && "result" in body) return body.result;
      const error = "error" in body && typeof body.error === "object" && body.error !== null ? body.error as Record<string, unknown> : {};
      throw errorFromServerCode(error.code, error.scope);
    },
  };
}
