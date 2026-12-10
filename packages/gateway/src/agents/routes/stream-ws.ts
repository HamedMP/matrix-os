import type { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import {
  AGENT_REPLY_STREAM_QUERY, AGENTS_STREAM_PATH, INBOX_REPING_STREAM_QUERY, AgentsStreamCursorSchema, parseAgentsClientFrame, type AgentsServerFrame,
} from "@matrix-os/contracts/agents-orchestration";
import { AgentsError } from "../errors.js";
import type { AgentsStreamSubscription } from "../stream-hub.js";
import type { AgentsRouteContext } from "./context.js";

/**
 * `/ws/agents/stream?after=<seq>` (WS-2 S5 cursor convention). Auth and subscription setup are awaited
 * before the first frame; failures send one generic error frame and close.
 * Client frames (`ping`, `resume`) are size-checked, parsed and schema-validated.
 */
/** How often open streams re-ask the gate; one timer for all of them, only while any is open. */
export const STREAM_GATE_CHECK_MS = 15_000;

export function registerAgentsStreamWebSocket(options: {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  context: AgentsRouteContext;
  gateCheckMs?: number;
}): void {
  // Open sockets, each with how to end it. Bounded by the hub's subscriber cap; emptied on close.
  const open = new Set<() => void>();
  let gateTimer: ReturnType<typeof setInterval> | null = null;
  let checking = false;
  const stopWatching = () => {
    if (gateTimer && open.size === 0) {
      clearInterval(gateTimer);
      gateTimer = null;
    }
  };
  const watch = (end: () => void) => {
    open.add(end);
    gateTimer ??= setInterval(() => {
      if (checking) return;
      checking = true;
      // The gate is the same request-time check the routes use (WS-2 caches it); off or failing ends every stream.
      options.context.enabled().catch((error: unknown) => {
        console.warn("[agents] stream gate check failed:", error instanceof Error ? error.name : "unknown_error");
        return false;
      }).then((enabled) => {
        checking = false;
        if (enabled) return;
        for (const end of [...open]) end();
      });
    }, options.gateCheckMs ?? STREAM_GATE_CHECK_MS);
    gateTimer.unref?.();
  };
  options.app.get(AGENTS_STREAM_PATH, options.upgradeWebSocket((c) => {
    let handle: AgentsStreamSubscription | null = null;
    let closed = false;
    let opening: Promise<void> | null = null;
    let end: (() => void) | null = null;
    let gateOff = false;
    const release = () => {
      closed = true;
      handle?.close();
      handle = null;
      if (end) open.delete(end);
      end = null;
      stopWatching();
    };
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
              includeLastReplyAt: c.req.query(AGENT_REPLY_STREAM_QUERY) === "1",
              includeNextRepingAt: c.req.query(INBOX_REPING_STREAM_QUERY) === "1",
              close: () => { if (!gateOff) ws.close(1001, "Agents stream closed"); },
              backlog: () => {
                const raw = ws.raw as { bufferedAmount?: unknown } | undefined;
                return typeof raw?.bufferedAmount === "number" ? raw.bufferedAmount : 0;
              },
            });
            if (closed) {
              handle.close();
              return;
            }
            end = () => {
              // The flag went off (rollback): stop events at once, tell the client why, close.
              gateOff = true;
              release();
              try {
                send({ type: "error", code: "unavailable" });
              } catch (sendError: unknown) {
                console.warn("[agents] stream error frame failed:", sendError instanceof Error ? sendError.name : "unknown_error");
              }
              ws.close(1008, "Agents stream unavailable");
            };
            watch(end);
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
        release();
      },
    };
  }));
}
