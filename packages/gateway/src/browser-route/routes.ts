import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { WSContext } from "hono/ws";
import type { StudioV2StartupContext } from "../server/studio-v2-startup.js";
import { createEgressPolicy } from "./egress-policy.js";
import { createRouteSession } from "./route-session.js";
import { createRouteTickets } from "./tickets.js";

const MAX_SESSIONS = 32;

export interface BrowserRouteDeps {
  app: Hono;
  upgradeWebSocket: StudioV2StartupContext["upgradeWebSocket"];
  requirePrincipal: (c: Context) => { userId: string };
  /** `studio_v2_ws9` on and the routed-browser kill switch off. */
  enabled: () => boolean | Promise<boolean>;
  /** How often open routes re-check `enabled` (the kill switch); default 15 s. */
  switchCheckMs?: number;
  /** Product analytics: `ws9_route_state {state}` (an enum only). */
  onRouteState?: (state: "routed" | "closed" | "route_lost" | "busy") => void;
  selfPorts: readonly number[];
  decide?: ReturnType<typeof createEgressPolicy>;
}

function bytesOf(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data) && data.every((part) => part instanceof Uint8Array)) {
    const total = data.reduce((sum, part: Uint8Array) => sum + part.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of data as Uint8Array[]) { merged.set(part, offset); offset += part.byteLength; }
    return merged;
  }
  return null;
}

/**
 * Routed browser egress on the routing computer (spec 2787 C2):
 * `POST /api/browser/route-tickets` mints a single-use 60 s ticket for the
 * owner; `/ws/browser/route` carries the tab's TCP streams once that ticket is
 * the first frame. Off (flag or kill switch) answers 503 and closes sessions.
 */
export function registerBrowserRouteRoutes(deps: BrowserRouteDeps) {
  const tickets = createRouteTickets();
  const decide = deps.decide ?? createEgressPolicy({ selfPorts: deps.selfPorts });
  const sessions = new Set<{ shutdown: (code?: "closed" | "route_lost") => void }>();

  deps.app.post("/api/browser/route-tickets", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "Request body too large" }, 413) }), async (c) => {
    if (!(await deps.enabled())) return c.json({ error: "unavailable" }, 503);
    let ownerId: string;
    try {
      ownerId = deps.requirePrincipal(c).userId;
    } catch (error: unknown) {
      console.warn("[browser-route] Ticket principal rejected:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Unauthorized" }, 401);
    }
    const minted = tickets.mint(ownerId);
    c.header("Cache-Control", "no-store");
    return c.json({ ticket: minted.ticket, expiresAt: new Date(minted.expiresAt).toISOString() });
  });

  deps.app.get("/ws/browser/route", async (c, next) => {
    if (!(await deps.enabled())) return c.json({ error: "unavailable" }, 503);
    // A ticket must never travel in the URL, where proxies and logs keep it.
    if (c.req.query("ticket") !== undefined) return c.json({ error: "Invalid route request" }, 400);
    return next();
  }, deps.upgradeWebSocket((c) => {
    let session: ReturnType<typeof createRouteSession> | null = null;
    return {
      onOpen(_event, ws: WSContext) {
        let ownerId: string;
        try {
          ownerId = deps.requirePrincipal(c).userId;
        } catch (error: unknown) {
          console.warn("[browser-route] Socket principal rejected:", error instanceof Error ? error.name : "UnknownError");
          ws.close(1008, "Unauthorized");
          return;
        }
        if (sessions.size >= MAX_SESSIONS) {
          deps.onRouteState?.("busy");
          ws.close(1013, "Route busy");
          return;
        }
        const raw = ws.raw as { bufferedAmount?: number } | undefined;
        session = createRouteSession({
          ownerId,
          decide,
          redeemTicket: (ticket) => tickets.redeem(ticket),
          transport: {
            send: (frame) => ws.send(frame),
            close: (code, reason) => ws.close(code, reason),
            bufferedAmount: () => raw?.bufferedAmount ?? 0,
          },
        });
        sessions.add(session);
      },
      onMessage(event) {
        const bytes = bytesOf(event.data);
        if (!bytes) { session?.shutdown("closed"); return; }
        const wasAuthed = session?.isAuthed() ?? false;
        session?.handle(bytes);
        if (!wasAuthed && session?.isAuthed()) deps.onRouteState?.("routed");
      },
      onClose() {
        if (session) {
          sessions.delete(session);
          if (session.isAuthed()) deps.onRouteState?.("closed");
          session.shutdown("closed");
        }
      },
      onError() {
        if (session) {
          sessions.delete(session);
          if (session.isAuthed()) deps.onRouteState?.("route_lost");
          session.shutdown("route_lost");
        }
      },
    };
  }));

  // The kill switch also ends routes that are already open, not only new tickets.
  let checking = false;
  const switchCheck = setInterval(() => {
    if (sessions.size === 0 || checking) return;
    checking = true;
    void Promise.resolve(deps.enabled()).then((on) => {
      if (on) return;
      for (const session of sessions) session.shutdown("closed");
      sessions.clear();
    }, (error: unknown) => {
      console.warn("[browser-route] Switch check failed:", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => { checking = false; });
  }, deps.switchCheckMs ?? 15_000);
  switchCheck.unref?.();

  return {
    /** Shutdown drain: every stream gets a close frame, so tabs show "Route lost", never a direct load. */
    close(): void {
      clearInterval(switchCheck);
      for (const session of sessions) session.shutdown("route_lost");
      sessions.clear();
    },
    sessionCount: () => sessions.size,
  };
}
