import { computerAgentsSocketFor, createMatrixClient, type Computer, MatrixClientError, MAX_STREAM_MS, type ClientErrorCode, type ClientTransport, type MatrixClient } from "@matrix-os/client";
import { AppError } from "../../../shared/app-error";
import type { DesktopRequestSession } from "../../../shared/request-session";
import type { ApiClient } from "./api";
import { useEffect, useSyncExternalStore } from "react";
import type { StudioV2Flag } from "@matrix-os/contracts/public-api";
import { useConnection } from "../stores/connection";

/** The renderer session authenticates WebSocket upgrades at the trusted platform origin in main. */
export function desktopAgentsSocketFor(platformHost: string, computer: Computer, signal: AbortSignal) {
  return computerAgentsSocketFor(platformHost, computer, signal);
}

const STATUS_CODES: Record<number, ClientErrorCode> = {
  400: "invalid_request", 401: "unauthorized", 403: "denied", 404: "not_found", 409: "conflict",
  413: "too_large", 429: "busy", 503: "unavailable", 504: "timeout",
};

/** Electron's runtime-bound ApiClient as an `@matrix-os/client` transport (spec 2773 S2). */
export function apiClientTransport(api: ApiClient): ClientTransport {
  return {
    async call(operation, input, options) {
      options?.signal?.throwIfAborted();
      try {
        const reply = await api.post<{ ok: boolean; result?: unknown }>(`/api/v1/${encodeURIComponent(operation)}`, input ?? {}, {
          ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
        });
        options?.signal?.throwIfAborted();
        if (!reply || reply.ok !== true) throw new MatrixClientError("unavailable");
        return reply.result;
      } catch (error: unknown) {
        options?.signal?.throwIfAborted();
        if (error instanceof MatrixClientError) throw error;
        if (error instanceof AppError) {
          if (error.category === "offline") throw new MatrixClientError("offline");
          if (error.category === "timeout") throw new MatrixClientError("timeout");
          throw new MatrixClientError(STATUS_CODES[error.httpStatus ?? 0] ?? "unavailable");
        }
        throw new MatrixClientError("unavailable");
      }
    },
  };
}

const jsonResponse = (body: unknown, status: number) =>
  new Response(JSON.stringify(body ?? null), { status, headers: { "content-type": "application/json" } });

/** How long a stream may take to answer with headers; its body then lives up to the SDK's MAX_STREAM_MS. */
export const ELECTRON_STREAM_HEADER_TIMEOUT_MS = 15_000;

/** An event stream through the ApiClient: the caller's signal closes it (re-review P1), with separate header and body deadlines. */
async function openSdkStream(api: ApiClient, path: string, callerSignal: AbortSignal | null | undefined): Promise<Response> {
  const headerDeadline = new AbortController();
  const timer = setTimeout(() => headerDeadline.abort(), ELECTRON_STREAM_HEADER_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, headerDeadline.signal]) : headerDeadline.signal;
  try {
    return await api.openStream(path, { accept: "text/event-stream", signal, timeoutMs: MAX_STREAM_MS });
  } finally {
    // Headers arrived (or failed): the deadline must not cut the body short.
    clearTimeout(timer);
  }
}

/**
 * A `fetch` for `@matrix-os/client` that goes through Electron's signed-in ApiClient
 * (Codex P1): event streams via openStream, JSON via get/post/delete. The renderer's own
 * origin is a file: page, so a plain fetch would never reach Matrix.
 */
export function electronFetch(api: ApiClient): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "https://matrix.invalid");
    const path = `${url.pathname}${url.search}`;
    const headers = new Headers(init?.headers);
    const method = (init?.method ?? "GET").toUpperCase();
    try {
      if (method === "GET" && headers.get("accept")?.includes("text/event-stream")) {
        return await openSdkStream(api, path, init?.signal);
      }
      const body = typeof init?.body === "string" && init.body.length > 0 ? JSON.parse(init.body) as unknown : undefined;
      if (method === "GET") return jsonResponse(await api.get<unknown>(path), 200);
      if (method === "POST") return jsonResponse(await api.post<unknown>(path, body ?? {}), 200);
      if (method === "DELETE") return jsonResponse(await api.delete<unknown>(path, body), 200);
      return jsonResponse({ ok: false, error: { code: "invalid_request" } }, 400);
    } catch (error: unknown) {
      if (error instanceof AppError) {
        // offline/timeout surface as network failures, so the SDK reports them as such.
        if (error.category === "offline" || error.category === "timeout") throw new TypeError(error.category);
        const status = error.httpStatus ?? 503;
        return jsonResponse({ ok: false, error: { code: STATUS_CODES[status] ?? "unavailable" } }, status);
      }
      throw error;
    }
  }) as typeof fetch;
}

function createDesktopMatrixClient(api: ApiClient, localSlot?: string): MatrixClient {
  const transport = apiClientTransport(api);
  return createMatrixClient({
    // The app domain serves platform operations itself and forwards the rest to the computer.
    platformUrl: "", gatewayUrl: "", auth: { kind: "session" }, fetch: electronFetch(api),
    gatewayTransport: transport, platformTransport: transport,
    ...(localSlot ? { localSlot } : {}),
    capabilities: { localTerminals: true, embeds: true, routedBrowser: true },
  });
}

/** A client pinned to the credential generation and runtime selected in the trusted core. */
export function createSessionMatrixClient(api: ApiClient, session: DesktopRequestSession): MatrixClient {
  return createDesktopMatrixClient(api.forSession(session), session.runtimeSlot);
}

const clients = new WeakMap<ApiClient, MatrixClient>();
/** One client per ApiClient (a signed-in computer); dropped with it on sign-out or computer switch. */
export function matrixClientFor(api: ApiClient): MatrixClient {
  let client = clients.get(api);
  if (!client) {
    client = createDesktopMatrixClient(api);
    clients.set(api, client);
  }
  return client;
}

/** A Studio v2 flag of the signed-in computer, from `system.describe`; off until known (fail closed). */
export function useDesktopStudioFlag(flag: StudioV2Flag): boolean {
  const api = useConnection((state) => state.api);
  const flags = api ? matrixClientFor(api).flags : null;
  const value = useSyncExternalStore(
    (listener) => flags ? flags.subscribe(listener) : () => undefined,
    () => flags?.get(flag) ?? false,
    () => false,
  );
  useEffect(() => {
    if (flags && !flags.loaded) void flags.refresh();
  }, [flags]);
  return value;
}
