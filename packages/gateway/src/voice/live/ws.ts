import type { Hono } from "hono";
import type { createNodeWebSocket } from "@hono/node-ws";
import { VOICE_SESSION_WS_PATH, type VoiceRuntime } from "./runtime.js";

/**
 * `/ws/voice/session?ticket=`: the gateway's normal owner auth runs on the upgrade
 * (query token allowed for browsers), then the runtime checks the single-use ticket
 * before any frame is read.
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
    };
  }));
}
