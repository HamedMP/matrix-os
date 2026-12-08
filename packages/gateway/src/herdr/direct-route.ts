import { z } from "zod/v4";
import type { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { WebSocket } from "ws";
import {
  HERDR_DIRECT_WS_PATH, HerdrDirectTicketSchema, createHerdrTicketVerifier,
} from "@matrix-os/contracts/herdr-direct";
import { createDirectSession } from "./direct-session.js";
import type { DirectCoreSocket } from "./direct-core.js";

const MAX_OWNER_SOCKETS = 4;
const MAX_PENDING_UPGRADES = 32;
const PING_INTERVAL_MS = 10_000;
const STALE_AFTER_MS = 20_000;
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const Query = z.strictObject({ ticket: z.tuple([HerdrDirectTicketSchema]) });

type Client = { session: ReturnType<typeof createDirectSession>; ws: WebSocket; lastPong: number };

export function mountHerdrDirectRoute(options: Parameters<typeof createHerdrTicketVerifier>[0] & {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket<WebSocket>;
  openCore(): DirectCoreSocket;
  enabled(): Promise<boolean>;
}): () => void {
  const tickets = createHerdrTicketVerifier(options);
  // This gateway serves one owner. Both admission and onOpen enforce the cap.
  const clients = new Set<Client>();
  let pending = 0;
  let draining = false;

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const client of clients) {
      try {
        if (now - client.lastPong >= STALE_AFTER_MS) client.session.close(1001, "connection_stale");
        else client.ws.ping();
      } catch (error: unknown) {
        console.warn("[herdr-direct] heartbeat failed", error instanceof Error ? error.constructor.name : "UnknownError");
        client.session.close(1001, "connection_stale");
      }
    }
  }, PING_INTERVAL_MS);
  sweep.unref();

  options.app.get(HERDR_DIRECT_WS_PATH, async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (draining) return c.json({ error: "runtime_unavailable" }, 503);
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket" || new URL(c.req.url).pathname !== HERDR_DIRECT_WS_PATH) {
      return c.json({ error: "forbidden" }, 403);
    }
    // All logs below use fixed messages and omit the full upgrade URL.
    const query = Query.safeParse(c.req.queries());
    if (!query.success) return c.json({ error: "forbidden" }, 403);
    if (pending >= MAX_PENDING_UPGRADES) return c.json({ error: "rate_limited" }, 429);
    pending += 1;
    try {
      if (!await tickets.consume(query.data.ticket[0]) || !await options.enabled()) {
        return c.json({ error: "forbidden" }, 403);
      }
    } catch (error: unknown) {
      console.warn("[herdr-direct] admission unavailable", error instanceof Error ? error.constructor.name : "UnknownError");
      return c.json({ error: "runtime_unavailable" }, 503);
    } finally {
      pending -= 1;
    }
    if (draining) return c.json({ error: "runtime_unavailable" }, 503);
    if (clients.size >= MAX_OWNER_SOCKETS) return c.json({ error: "rate_limited" }, 429);
    await next();
  }, options.upgradeWebSocket(() => {
    let client: Client | undefined;
    return {
      onOpen(_event, ws) {
        if (draining || clients.size >= MAX_OWNER_SOCKETS || !ws.raw) {
          ws.close(draining ? 1001 : 1008, "runtime_unavailable");
          return;
        }
        const raw = ws.raw;
        const session = createDirectSession({
          openCore: options.openCore,
          send(data) {
            if (raw.readyState !== 1 || raw.bufferedAmount > MAX_BUFFERED_BYTES) {
              session.close(1001, "runtime_unavailable");
              return;
            }
            raw.send(data);
          },
          close(code, reason) {
            if (client) clients.delete(client);
            ws.close(code, reason);
          },
        });
        client = { session, ws: raw, lastPong: Date.now() };
        clients.add(client);
        raw.on("pong", () => { if (client) client.lastPong = Date.now(); });
      },
      onMessage(event) {
        if (typeof event.data === "string" || event.data instanceof ArrayBuffer) client?.session.message(event.data);
        else client?.session.close(1008, "invalid_frame");
      },
      onClose() { client?.session.close(1001, "connection_closed"); },
      onError() { client?.session.close(1011, "runtime_unavailable"); },
    };
  }));

  return () => {
    draining = true;
    clearInterval(sweep);
    for (const { session } of clients) session.close(1001, "gateway_shutdown");
  };
}
