import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { BroadcastRequestSchema, SendAgainRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";

const BroadcastIdSchema = z.string().uuid();

/** BRD-1: one note to up to 20 agents, with an outcome each. */
export function createAgentsBroadcastRoutes(context: AgentsRouteContext): Hono {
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
  function broadcastId(c: Context): string {
    const parsed = BroadcastIdSchema.safeParse(c.req.param("broadcastId"));
    if (!parsed.success) throw new AgentsError("invalid_request");
    return parsed.data;
  }

  app.post("/broadcasts", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const input = BroadcastRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ broadcast: await services.broadcasts.send(services.ownerId, input.data) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "broadcast send");
    }
  });
  app.get("/broadcasts/:broadcastId", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json({ broadcast: await services.broadcasts.get(services.ownerId, broadcastId(c)) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "broadcast get");
    }
  });
  app.post("/broadcasts/:broadcastId/send-again", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = broadcastId(c);
      const input = SendAgainRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ broadcast: await services.broadcasts.sendAgain(services.ownerId, id, input.data.nodeIds) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "broadcast send again");
    }
  });
  return app;
}
