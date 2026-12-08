import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { BrowserAgentTabEventSchema, BrowserAgentTabIdSchema } from "@matrix-os/contracts";
import type { BrowserLabHandle } from "../browser-lab/routes.js";
import {
  isInteractiveOwnerPrincipal, isRequestPrincipalError, mapRequestPrincipalError,
  type getOptionalRequestPrincipal,
} from "../request-principal.js";
import { createBrowserAgentTabFeed } from "./agent-tab-feed.js";
import { SharedBrowserError } from "../shared-browser/broker.js";

type AgentTabs = NonNullable<BrowserLabHandle["agentTabs"]>;
const EventCursor = z.string().regex(/^[0-9]{1,16}$/).transform(Number).pipe(BrowserAgentTabEventSchema.shape.revision);
type RouteEnv = { Variables: { agentTabs: AgentTabs; ownerId: string } };

export function registerBrowserAgentTabRoutes(app: Hono, options: {
  agentTabs?: AgentTabs;
  optionalPrincipal: typeof getOptionalRequestPrincipal;
  ownerId?: string;
  enabled: () => Promise<boolean>;
}) {
  const routes = new Hono<RouteEnv>();
  const feed = options.agentTabs && createBrowserAgentTabFeed(options.agentTabs, options.enabled);
  let closed = false;
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    let principal;
    try {
      principal = options.optionalPrincipal(c);
    } catch (error) {
      if (!isRequestPrincipalError(error)) throw error;
      const result = mapRequestPrincipalError(error, "unavailable");
      if (result.log) console.warn("[agent-tabs] Principal unavailable", error.name);
      return c.json({ error: result.status === 401 ? "unauthorized" : "unavailable" }, result.status);
    }
    if (!principal || !isInteractiveOwnerPrincipal(c, principal)) return c.json({ error: "unauthorized" }, 401);
    if (options.ownerId && principal.userId !== options.ownerId) return c.json({ error: "forbidden" }, 403);
    const tabs = options.agentTabs;
    if (closed || !tabs || !options.ownerId || !(await options.enabled()) || closed) return c.json({ error: "unavailable" }, 503);
    if (principal.userId !== tabs.ownerId) return c.json({ error: "forbidden" }, 403);
    const origin = c.req.header("origin");
    if (origin && !tabs.isAllowedOrigin(origin)) return c.json({ error: "forbidden" }, 403);

    c.set("agentTabs", tabs);
    c.set("ownerId", principal.userId);
    await next();
  });

  routes.get("/", (c) => c.json(c.var.agentTabs.list()));
  routes.get("/events", (c) => {
    const cursor = EventCursor.optional().safeParse(c.req.header("last-event-id"));
    if (!cursor.success) return c.json({ error: "invalid_cursor" }, 400);
    const body = feed?.open(c.req.raw.signal, cursor.data);
    if (!body || body === "busy") return c.json({ error: "unavailable" }, 503);
    if (body === "resync_required") return c.json({ error: "resync_required" }, 409);
    return c.body(body, 200, {
      "Cache-Control": "no-store, no-transform",
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    });
  });
  const limit = bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: "body_too_large" }, 413) });
  const control = (action: "takeover" | "resume") => async (c: Context<RouteEnv, "/:tabId">) => {
    const id = BrowserAgentTabIdSchema.safeParse(c.req.param("tabId"));
    if (!id.success) return c.json({ error: "invalid_tab" }, 400);
    const tabs = c.var.agentTabs;
    const findTab = () => tabs.list().tabs.find((item) => item.tabId === id.data);
    if (!findTab()) return c.json({ error: "not_found" }, 404);
    try {
      await tabs.control(c.var.ownerId, { action }, id.data);
      const tab = findTab();
      return tab ? c.json(tab) : c.json({ error: "control_conflict" }, 409);
    } catch (error) {
      if (error instanceof SharedBrowserError && error.code !== "browser_unavailable") {
        return c.json({ error: "control_conflict" }, 409);
      }
      console.warn("[agent-tabs] Browser control unavailable", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "unavailable" }, 503);
    }
  };

  routes.post("/:tabId/take-control", limit, control("takeover"));
  routes.post("/:tabId/hand-back", limit, control("resume"));
  app.route("/api/ws9/browser/agent-tabs", routes);
  return {
    close() {
      closed = true;
      feed?.close();
    },
  };
}
