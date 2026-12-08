import { createMatrixClient, MatrixClientError, type ClientErrorCode, type ClientTransport, type MatrixClient } from "@matrix-os/client";
import { AppError } from "../../../shared/app-error";
import type { ApiClient } from "./api";
import { useEffect, useSyncExternalStore } from "react";
import type { StudioV2Flag } from "@matrix-os/contracts/public-api";
import { useConnection } from "../stores/connection";

const STATUS_CODES: Record<number, ClientErrorCode> = {
  400: "invalid_request", 401: "unauthorized", 403: "denied", 404: "not_found", 409: "conflict",
  413: "too_large", 429: "busy", 503: "unavailable", 504: "timeout",
};

/** Electron's runtime-bound ApiClient as an `@matrix-os/client` transport (spec 2773 S2). */
export function apiClientTransport(api: ApiClient): ClientTransport {
  return {
    async call(operation, input, options) {
      try {
        const reply = await api.post<{ ok: boolean; result?: unknown }>(`/api/v1/${encodeURIComponent(operation)}`, input ?? {}, {
          ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        });
        if (!reply || reply.ok !== true) throw new MatrixClientError("unavailable");
        return reply.result;
      } catch (error: unknown) {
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

const clients = new WeakMap<ApiClient, MatrixClient>();
/** One client per ApiClient (a signed-in computer); dropped with it on sign-out or computer switch. */
export function matrixClientFor(api: ApiClient): MatrixClient {
  let client = clients.get(api);
  if (!client) {
    client = createMatrixClient({ platformUrl: "", auth: { kind: "session" }, gatewayTransport: apiClientTransport(api), capabilities: { localTerminals: true, embeds: true, routedBrowser: true } });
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
