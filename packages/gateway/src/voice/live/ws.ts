import type { Hono } from "hono";
import type { createNodeWebSocket } from "@hono/node-ws";
import { VOICE_SESSION_LIMITS } from "@matrix-os/contracts/voice-session";
import { VOICE_SESSION_WS_PATH, type VoiceRuntime } from "./runtime.js";

/**
 * Caps inbound messages on one socket where they are received. The gateway's shared
 * WebSocket server keeps the `ws` default (100 MiB) for every route and has no
 * per-route option, so the limit goes on this socket's own receiver: a frame whose
 * header takes the message over `maxBytes` is refused with close code 1009 before
 * its payload is read. Other routes' sockets are untouched.
 *
 * `_receiver._maxPayload` is the field `ws` itself reads (8.x `lib/receiver.js`); it
 * is not public API. Returns false when it is not there, so the caller can say so;
 * the host's own size check still applies then, after assembly.
 */
export function limitInboundMessageBytes(raw: unknown, maxBytes: number): boolean {
  const receiver = (raw as { _receiver?: { _maxPayload?: unknown; _extensions?: unknown } | null } | null | undefined)?._receiver;
  if (!receiver || typeof receiver._maxPayload !== "number") return false;
  receiver._maxPayload = maxBytes;
  // A compressed message is also bounded after inflation, by the extension's own copy of the limit.
  const extensions = receiver._extensions;
  if (extensions && typeof extensions === "object") {
    for (const extension of Object.values(extensions as Record<string, { _maxPayload?: unknown } | null>)) {
      if (extension && typeof extension._maxPayload === "number") extension._maxPayload = maxBytes;
    }
  }
  return true;
}

/**
 * `/ws/voice/session?ticket=`: the gateway's normal owner auth runs on the upgrade
 * (query token allowed for browsers), then the runtime checks the single-use ticket
 * before any frame is read. Frames over the voice limit are refused by the socket's
 * receiver, not after the message is assembled.
 */
export function registerVoiceSessionWebSocket({ app, upgradeWebSocket, runtime }: {
  app: Hono;
  upgradeWebSocket: ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];
  runtime: VoiceRuntime;
}): void {
  app.get(VOICE_SESSION_WS_PATH, upgradeWebSocket(async (c) => {
    const handlers = await runtime.openSocket(c);
    return {
      onOpen(_event, ws) {
        // First, before any frame is read: this runs in the same tick as the upgrade.
        if (!limitInboundMessageBytes(ws.raw, VOICE_SESSION_LIMITS.maxFrameBytes)) console.warn("[voice] receive limit not applied; frames are checked after assembly");
        handlers.onOpen({
          send: (text) => ws.send(text),
          close: (code, reason) => ws.close(code, reason),
          bufferedAmount: () => {
            const raw = ws.raw as { bufferedAmount?: unknown } | undefined;
            return typeof raw?.bufferedAmount === "number" ? raw.bufferedAmount : 0;
          },
        });
      },
      onMessage(event) {
        const data = event.data;
        handlers.onMessage(typeof data === "string" ? data : new Uint8Array(0));
      },
      onClose() { handlers.onClose(); },
      // A refused frame or a broken socket: the session ends now, not when the peer closes its side.
      onError() { handlers.onError(); },
    };
  }));
}
