import {
  APP_OS_HOST_TIMEOUT_MS, APP_OS_SOCKET_PATH, APP_OS_STREAMS_PER_DOCUMENT,
  AppOsClientFrameSchema, AppOsServerFrameSchema,
  AppOsTerminalAttachInputSchema, AppOsTerminalFrameSchema, AppOsTerminalSendSchema,
  MAX_APP_OS_CLIENT_FRAME_BYTES, MAX_APP_OS_SNAPSHOT_CHUNK_BYTES, MAX_APP_OS_STREAM_BUFFER_BYTES,
  appOsUtf8Bytes, createAppOsChunkAssembler,
  type AppOsClientFrame, type AppOsCloseReason, type AppOsInput,
} from "@matrix-os/contracts/app-os";
import type { z } from "zod/v4";
import { errorFromServerCode, MatrixClientError } from "./errors.js";
import { joinUrl, type ClientAuth } from "./transport-http.js";

type TerminalEvent = z.output<typeof AppOsTerminalFrameSchema>;
type TerminalInput = z.input<typeof AppOsTerminalSendSchema>;

export interface TerminalConnection {
  send(frame: TerminalInput): void;
  close(): void;
}

export interface TerminalAttachHandlers {
  onEvent(event: TerminalEvent): void;
  onClose?(reason: AppOsCloseReason): void;
}

export type TerminalAttach = (
  input: AppOsInput<"terminal.tab.attach">, handlers: TerminalAttachHandlers,
) => Promise<TerminalConnection>;

const STREAM_ID = "terminal";
const PING_MS = 20_000;
// One JSON-encoded snapshot chunk, even when every byte needs escaping.
const MAX_SERVER_FRAME_BYTES = MAX_APP_OS_SNAPSHOT_CHUNK_BYTES * 6 + 4_096;

export function createTerminalSocket(options?: {
  base(): Promise<string>;
  auth: ClientAuth;
  WebSocket?: typeof WebSocket;
}) {
  // One bounded socket per attachment. A pending open occupies a slot until it settles.
  const active = new Set<() => void>();
  let disposed = false;

  const attach: TerminalAttach = async (input, handlers) => {
    const parsed = AppOsTerminalAttachInputSchema.safeParse(input);
    if (!parsed.success) throw new MatrixClientError("invalid_request");
    if (disposed || !options) throw new MatrixClientError("unavailable");
    const Socket = options.WebSocket ?? globalThis.WebSocket;
    if (!Socket) throw new MatrixClientError("unavailable");
    if (active.size >= APP_OS_STREAMS_PER_DOCUMENT) throw new MatrixClientError("busy");

    let resolve!: (connection: TerminalConnection) => void;
    let reject!: (error: MatrixClientError) => void;
    const ready = new Promise<TerminalConnection>((onReady, onError) => {
      resolve = onReady;
      reject = onError;
    });
    let chunks: ReturnType<typeof createAppOsChunkAssembler> | undefined = createAppOsChunkAssembler(STREAM_ID);
    let socket: WebSocket | undefined;
    let opened = false;
    let requested = false;
    let closed = false;
    let ping: ReturnType<typeof setInterval> | undefined;
    const timeout = setTimeout(() => finish("unavailable", new MatrixClientError("timeout")), APP_OS_HOST_TIMEOUT_MS);

    function finish(reason: AppOsCloseReason = "closed", error = new MatrixClientError("unavailable")) {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      clearInterval(ping);
      active.delete(finish);
      chunks = undefined;
      const peer = socket;
      socket = undefined;
      if (peer && peer.readyState < Socket.CLOSING) peer.close();
      if (!opened) reject(error);
      else {
        try { handlers.onClose?.(reason); }
        catch (cause: unknown) {
          console.warn("[matrix-client] terminal close listener failed", cause instanceof Error ? cause.name : "UnknownError");
        }
      }
    }

    function send(frame: AppOsClientFrame) {
      if (closed || socket?.readyState !== Socket.OPEN) throw new MatrixClientError("unavailable");
      const text = JSON.stringify(AppOsClientFrameSchema.parse(frame));
      const size = appOsUtf8Bytes(text);
      if (size > MAX_APP_OS_CLIENT_FRAME_BYTES) throw new MatrixClientError("too_large");
      if (socket.bufferedAmount + size > MAX_APP_OS_STREAM_BUFFER_BYTES) {
        const error = new MatrixClientError("too_large");
        finish("overflow", error);
        throw error;
      }
      try { socket.send(text); }
      catch (error: unknown) {
        const failure = new MatrixClientError("offline", { cause: error });
        finish("unavailable", failure);
        throw failure;
      }
    }

    const connection: TerminalConnection = {
      send(frame) {
        if (parsed.data.mode !== "control") throw new MatrixClientError("denied");
        const validated = AppOsTerminalSendSchema.safeParse(frame);
        if (!validated.success) throw new MatrixClientError("invalid_request");
        send({ type: "data", id: STREAM_ID, frame: validated.data });
      },
      close: () => finish(),
    };

    function deliver(event: unknown) {
      const result = AppOsTerminalFrameSchema.safeParse(event);
      if (!opened || !result.success) throw new MatrixClientError("unavailable");
      handlers.onEvent(result.data);
    }

    function receive({ data }: MessageEvent) {
      if (closed) return;
      try {
        if (typeof data !== "string" || appOsUtf8Bytes(data) > MAX_SERVER_FRAME_BYTES) throw new MatrixClientError("too_large");
        const frame = AppOsServerFrameSchema.parse(JSON.parse(data));
        if ("id" in frame && frame.id !== STREAM_ID) throw new MatrixClientError("unavailable");
        switch (frame.type) {
          case "ready":
            if (requested) throw new MatrixClientError("unavailable");
            requested = true;
            send({ type: "open", id: STREAM_ID, operation: "terminal.tab.attach", input: parsed.data });
            break;
          case "opened":
            if (!requested || opened) throw new MatrixClientError("unavailable");
            opened = true;
            clearTimeout(timeout);
            resolve(connection);
            ping = setInterval(() => {
              try { send({ type: "ping" }); }
              catch (error: unknown) { finish("unavailable", error instanceof MatrixClientError ? error : undefined); }
            }, PING_MS);
            break;
          case "event":
            deliver(frame.event);
            break;
          case "chunk": {
            if (!opened) throw new MatrixClientError("unavailable");
            const result = chunks?.push(frame);
            if (result?.done) deliver(result.event);
            break;
          }
          case "error":
            finish("denied", errorFromServerCode(frame.error.code));
            break;
          case "closed":
            finish(frame.reason);
            break;
        }
      } catch (error: unknown) {
        finish("unavailable", error instanceof MatrixClientError ? error : undefined);
      }
    }

    active.add(finish);
    const { base, auth } = options;
    void (async () => {
      try {
        const url = new URL(joinUrl(await base(), APP_OS_SOCKET_PATH), globalThis.location?.href);
        if (url.protocol === "https:") url.protocol = "wss:";
        if (url.protocol === "http:") url.protocol = "ws:";
        if (url.protocol !== "ws:" && url.protocol !== "wss:") throw new MatrixClientError("invalid_request");
        if (auth.kind === "bearer") {
          url.searchParams.set("token", typeof auth.token === "string" ? auth.token : await auth.token());
        }
        if (closed) return;
        socket = new Socket(url);
        socket.addEventListener("message", receive);
        socket.addEventListener("close", () => finish("unavailable"));
        socket.addEventListener("error", () => finish("unavailable", new MatrixClientError("offline")));
      } catch (error: unknown) {
        finish("unavailable", error instanceof MatrixClientError ? error : undefined);
      }
    })();
    return ready;
  };

  return {
    attach,
    dispose() {
      disposed = true;
      for (const close of active) close();
    },
  };
}

export type TerminalSocket = ReturnType<typeof createTerminalSocket>;
