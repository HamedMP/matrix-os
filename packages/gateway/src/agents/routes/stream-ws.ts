import type { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import {
  AGENTS_STREAM_PATH, AgentsStreamCursorSchema, parseAgentsClientFrame, type AgentsServerFrame,
} from "@matrix-os/contracts/agents-orchestration";
import { AgentsError } from "../errors.js";
import type { AgentsStreamSubscription } from "../stream-hub.js";
import type { AgentsRouteContext } from "./context.js";

/**
 * `/ws/agents/stream?after=<seq>` (WS-2 S5 cursor convention). Auth and subscription setup are awaited
 * before the first frame; failures send one generic error frame and close.
 * Client frames (`ping`, `resume`) are size-checked, parsed and schema-validated.
 */
export function registerAgentsStreamWebSocket(options: {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  context: AgentsRouteContext;
}): void {
  options.app.get(AGENTS_STREAM_PATH, options.upgradeWebSocket((c) => {
    let handle: AgentsStreamSubscription | null = null;
    let closed = false;
    let opening: Promise<void> | null = null;
    return {
      onOpen(_event, ws) {
        const send = (frame: AgentsServerFrame) => ws.send(JSON.stringify(frame));
        opening = (async () => {
          try {
            const services = await options.context.authorize(c);
            const rawCursor = c.req.query("after");
            const cursor = rawCursor === undefined ? null : AgentsStreamCursorSchema.safeParse(rawCursor);
            if (cursor && !cursor.success) throw new AgentsError("invalid_request");
            if (closed) return;
            handle = await services.stream.subscribe(services.ownerId, cursor ? cursor.data : null, {
              send,
              close: () => ws.close(1001, "Agents stream closed"),
              backlog: () => {
                const raw = ws.raw as { bufferedAmount?: unknown } | undefined;
                return typeof raw?.bufferedAmount === "number" ? raw.bufferedAmount : 0;
              },
            });
            if (closed) handle.close();
          } catch (error: unknown) {
            const code = error instanceof AgentsError
              ? (error.code === "feature_disabled" ? "feature_disabled" : error.code === "unavailable" ? "unavailable" : error.code === "invalid_request" ? "invalid_frame" : "not_found")
              : "unavailable";
            if (!(error instanceof AgentsError)) console.warn("[agents] stream subscribe failed:", error instanceof Error ? error.name : "unknown_error");
            try {
              send({ type: "error", code });
            } catch (sendError: unknown) {
              console.warn("[agents] stream error frame failed:", sendError instanceof Error ? sendError.name : "unknown_error");
            }
            ws.close(1008, "Agents stream unavailable");
          }
        })();
      },
      async onMessage(event, ws) {
        await opening;
        const frame = parseAgentsClientFrame(typeof event.data === "string" ? event.data : null);
        if (!frame) {
          ws.close(1003, "Invalid message");
          return;
        }
        handle?.touch();
        if (frame.type === "resume") handle?.resume(frame.cursor);
      },
      onClose() {
        closed = true;
        handle?.close();
        handle = null;
      },
    };
  }));
}
