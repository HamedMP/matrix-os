import type { Context, Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import { BrowserViewClientFrameSchema, type BrowserViewClientFrame } from "@matrix-os/contracts/browser-runs";
import type { BrowserViewRelay, ViewSink } from "./view-relay.js";

/** Also in auth.ts `WS_QUERY_TOKEN_PATH_PATTERNS`: browsers can't set headers on a WebSocket upgrade. */
export const BROWSER_VIEW_WS_PATH_PATTERN = /^\/ws\/browser\/runs\/[A-Za-z0-9_-]{1,128}\/view$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;
const TICKET = /^[A-Za-z0-9_-]{43}$/;
const MAX_CLIENT_FRAME_CHARS = 1_024;
/** A viewer more than ~1 MB behind gets no more frames until it drains (the relay keeps the newest two). */
const MAX_BUFFERED_BYTES = 1_048_576;

/**
 * `WS /ws/browser/runs/:runId/view` (spec 2787 browser-use §Security architecture): the owner's session plus a
 * 60 s single-use ticket bound to the owner and run, both checked before the upgrade. Watch-only until V2:
 * schema-valid input frames are ignored, anything else closes the socket.
 */
export function registerBrowserViewWebSocket(options: {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  relay: BrowserViewRelay;
  ownerId: string;
  /** The interactive owner session (never an app, token or delegated principal). */
  isOwner(context: Context): boolean;
  /** V2: a schema-valid owner input frame; the receiver decides whether it reaches the page. */
  onInput?(runId: string, frame: BrowserViewClientFrame): void;
}): void {
  const path = "/ws/browser/runs/:runId/view";
  options.app.get(path, async (c, next) => {
    const runId = c.req.param("runId");
    const ticket = c.req.query("ticket") ?? "";
    let owner = false;
    try {
      owner = options.isOwner(c);
    } catch (error: unknown) {
      console.warn("[browser-view] principal unavailable", error instanceof Error ? error.name : "UnknownError");
    }
    // The ticket is redeemed (spent) only after every other check passed.
    if (!owner || !RUN_ID.test(runId) || !TICKET.test(ticket) || !options.relay.redeemTicket(ticket, options.ownerId, runId)) {
      return c.text("Forbidden", 403);
    }
    await next();
  }, options.upgradeWebSocket((c) => {
    const runId = c.req.param("runId") ?? "";
    let handle: { detach(): void } | null = null;
    return {
      onOpen(_event, ws) {
        const backedUp = () => {
          const raw = ws.raw as { bufferedAmount?: unknown } | undefined;
          return typeof raw?.bufferedAmount === "number" && raw.bufferedAmount > MAX_BUFFERED_BYTES;
        };
        const sink: ViewSink = {
          sendJson(message) { if (backedUp()) return false; ws.send(JSON.stringify(message)); return true; },
          // Frames are Node Buffers over a plain ArrayBuffer (never shared memory), so the narrower type holds.
          sendBinary(bytes) { if (backedUp()) return false; ws.send(bytes as Uint8Array<ArrayBuffer>); return true; },
          close() { ws.close(1000, "View closed"); },
        };
        handle = options.relay.attach({ ownerId: options.ownerId, runId, sink });
        if (!handle) ws.close(1013, "View unavailable");
      },
      onMessage(event, ws) {
        const raw = typeof event.data === "string" ? event.data : null;
        let frame: BrowserViewClientFrame | null = null;
        if (raw !== null && raw.length <= MAX_CLIENT_FRAME_CHARS) {
          try {
            frame = BrowserViewClientFrameSchema.safeParse(JSON.parse(raw)).data ?? null;
          } catch (error: unknown) {
            if (!(error instanceof SyntaxError)) throw error;
          }
        }
        if (!frame) { ws.close(1008, "Invalid frame"); return; }
        options.onInput?.(runId, frame);
      },
      onClose() {
        handle?.detach();
        handle = null;
      },
    };
  }));
}
