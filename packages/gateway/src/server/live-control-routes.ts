/** Live Control (spec 2798): capabilities route and the owner's session socket. */
import type { Context, Hono } from "hono";
import type { createNodeWebSocket } from "@hono/node-ws";
import { LIVE_CONTROL_LIMITS, LiveControlClientFrameSchema, type LiveControlErrorCode, type LiveControlServerFrame } from "@matrix-os/contracts/live-control";
import type { LiveControlRuntime } from "../live-control/runtime.js";
import type { LiveControlSession } from "../live-control/session.js";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";

export interface LiveControlRouteOptions {
  app: Hono;
  upgradeWebSocket: ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];
  runtime: LiveControlRuntime;
  getPrincipal(c: Context): RequestPrincipal;
}

/** Frames queued towards a client that has stopped reading; past this the socket is closed. */
const MAX_BUFFERED_BYTES = 1024 * 1024;
const report = (context: string, error: unknown) => console.warn(`[live-control] ${context}`, error instanceof Error ? error.name : "UnknownError");

function frameText(data: unknown): string | null {
  const limit = LIVE_CONTROL_LIMITS.clientFrameMaxBytes;
  if (typeof data === "string") return Buffer.byteLength(data) <= limit ? data : null;
  if (data instanceof ArrayBuffer) return data.byteLength <= limit ? Buffer.from(data).toString("utf8") : null;
  if (ArrayBuffer.isView(data)) return data.byteLength <= limit ? Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8") : null;
  return null;
}

export function registerLiveControlRoutes(options: LiveControlRouteOptions): void {
  const { app, upgradeWebSocket, runtime } = options;

  /** The owner, or the response that refuses anyone else. */
  function owner(c: Context): { ok: true } | { ok: false; status: 401 | 403 | 500; error: string } {
    try {
      return runtime.isOwner(options.getPrincipal(c).userId) ? { ok: true } : { ok: false, status: 403, error: "Forbidden" };
    } catch (error: unknown) {
      if (isRequestPrincipalError(error)) {
        const mapped = mapRequestPrincipalError(error, "Live Control request failed");
        if (mapped.log) report("owner resolution failed", error);
        return { ok: false, status: mapped.status, error: mapped.body.error };
      }
      report("owner resolution failed", error);
      return { ok: false, status: 500, error: "Live Control request failed" };
    }
  }

  app.get("/api/live-control/capabilities", (c) => {
    const allowed = owner(c);
    if (!allowed.ok) return c.json({ error: allowed.error }, allowed.status);
    return c.json(runtime.capabilities(), 200, { "Cache-Control": "no-store" });
  });

  app.get("/ws/live-control", upgradeWebSocket((c) => {
    let session: LiveControlSession | undefined;
    let authorized = false;
    let starting = false;
    let closed = false;

    return {
      onOpen(_event, ws) {
        const send = (frame: LiveControlServerFrame) => { try { ws.send(JSON.stringify(frame)); } catch (error: unknown) { report("socket send failed", error); } };
        if (!owner(c).ok) {
          send({ type: "error", code: "refused" });
          ws.close(1008, "Forbidden");
          return;
        }
        authorized = true;
      },
      onMessage(event, ws) {
        const send = (frame: LiveControlServerFrame) => {
          if (closed) return;
          const buffered = (ws.raw as { bufferedAmount?: number } | undefined)?.bufferedAmount ?? 0;
          if (buffered > MAX_BUFFERED_BYTES) { closed = true; void session?.end("disconnected"); ws.close(1013, "Client too slow"); return; }
          try { ws.send(JSON.stringify(frame)); } catch (error: unknown) { report("socket send failed", error); }
        };
        const reject = (code: LiveControlErrorCode) => { send({ type: "error", code }); closed = true; void session?.end("disconnected"); ws.close(1008, "Invalid frame"); };
        if (!authorized || closed) return;
        const raw = frameText(event.data);
        if (raw === null) { reject("invalid_frame"); return; }
        let json: unknown;
        try { json = JSON.parse(raw); } catch (error: unknown) {
          if (!(error instanceof SyntaxError)) report("frame parse failed", error);
          reject("invalid_frame");
          return;
        }
        const parsed = LiveControlClientFrameSchema.safeParse(json);
        if (!parsed.success) { reject("invalid_frame"); return; }
        const frame = parsed.data;
        if (frame.type === "start") {
          if (session || starting) return;
          starting = true;
          void runtime.open({ send, voiceReplies: frame.voiceReplies }).then(async (opened) => {
            if (!opened) { send({ type: "ended", reason: "unavailable" }); closed = true; ws.close(1013, "Unavailable"); return; }
            if (closed) { await opened.end("disconnected"); return; }
            session = opened;
            await opened.start();
          }).catch((error: unknown) => {
            report("session start failed", error);
            send({ type: "ended", reason: "unavailable" });
            closed = true;
            ws.close(1011, "Unavailable");
          });
          return;
        }
        if (session) session.receive(frame);
        else if (frame.type === "ping") send({ type: "pong" });
      },
      onClose() {
        closed = true;
        // Nothing may keep listening or acting once the owner's client is gone.
        void session?.end("disconnected");
      },
    };
  }));
}
