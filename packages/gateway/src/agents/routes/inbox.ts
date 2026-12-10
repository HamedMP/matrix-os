import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  INBOX_REPING_ACCEPT, InboxActRequestSchema, InboxListQuerySchema, InboxMarkReadRequestSchema, MAYBE_INPUT_KIND, StallDetailQuerySchema,
} from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import { terminalAgentsError } from "../terminal-errors.js";
import type { AgentsRouteContext } from "./context.js";

const ItemIdSchema = z.string().uuid();

/** `/api/agents/inbox*` (INB-1, INB-4, INB-6, INB-12). Owner only; preview and local-token callers never reach here. */
export function createAgentsInboxRoutes(context: AgentsRouteContext): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });

  async function body(c: Context): Promise<unknown> {
    try {
      return await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new AgentsError("invalid_request");
      throw error;
    }
  }

  app.get("/inbox", async (c) => {
    try {
      const services = await context.authorize(c);
      const query = InboxListQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new AgentsError("invalid_request");
      c.header("Cache-Control", "no-store");
      return c.json(await services.inbox.list(services.ownerId, query.data, c.req.header("Accept") === INBOX_REPING_ACCEPT));
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "inbox list");
    }
  });

  app.get("/inbox/counts", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json(await services.inbox.counts(services.ownerId));
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "inbox counts");
    }
  });

  app.get("/inbox/:itemId/stall", async (c) => {
    try {
      const services = await context.authorize(c);
      if (!context.isHuman(c)) throw new AgentsError("forbidden");
      const itemId = ItemIdSchema.safeParse(c.req.param("itemId"));
      const query = StallDetailQuerySchema.safeParse(c.req.query());
      if (!itemId.success || !query.success) throw new AgentsError("invalid_request");
      const item = await services.inbox.get(services.ownerId, itemId.data);
      c.header("Cache-Control", "no-store");
      return c.json(await services.watchdog.detail(item, { includeCwd: query.data.includeCwd === "1" }));
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "watchdog detail");
    }
  });

  app.post("/inbox/read", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const request = InboxMarkReadRequestSchema.safeParse(await body(c));
      if (!request.success) throw new AgentsError("invalid_request");
      return c.json(await services.inbox.markRead(services.ownerId, request.data));
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "inbox read");
    }
  });

  app.post("/inbox/:itemId/actions", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const itemId = ItemIdSchema.safeParse(c.req.param("itemId"));
      if (!itemId.success) throw new AgentsError("invalid_request");
      const request = InboxActRequestSchema.safeParse(await body(c));
      if (!request.success) throw new AgentsError("invalid_request");
      if (request.data.type === "nudge" || request.data.type === "interrupt") {
        const item = await services.inbox.get(services.ownerId, itemId.data);
        if (item.revision !== request.data.baseRevision) throw new AgentsError("stale_revision");
        if (item.kind === MAYBE_INPUT_KIND || item.target.kind !== "terminal") throw new AgentsError("invalid_request");
        const ref = { workspaceId: item.target.workspaceId, tabId: item.target.tabId };
        await (request.data.type === "nudge" ? services.nodes.nudge(ref) : services.nodes.interrupt(ref));
        return c.json({ item });
      }
      return c.json({ item: await services.inbox.act(services.ownerId, itemId.data, request.data) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "inbox action");
    }
  });

  return app;
}
