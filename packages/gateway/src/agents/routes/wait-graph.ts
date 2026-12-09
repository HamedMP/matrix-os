import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { RegisterWaitEdgeRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";

const EdgeIdSchema = z.string().uuid();

/** `agents.waitGraph.{get,register}` plus renew/release (LIV-3/4). Owner only. */
export function createAgentsWaitGraphRoutes(context: AgentsRouteContext): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 4 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  async function body(c: Context): Promise<unknown> {
    try {
      return await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new AgentsError("invalid_request");
      throw error;
    }
  }
  function edgeId(c: Context): string {
    const parsed = EdgeIdSchema.safeParse(c.req.param("edgeId"));
    if (!parsed.success) throw new AgentsError("invalid_request");
    return parsed.data;
  }

  app.get("/wait-graph", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json(await services.waitGraph.get(services.ownerId));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "wait graph");
    }
  });
  app.get("/wait-graph/cycles/:cycleId", async (c) => {
    try {
      const services = await context.authorize(c);
      const id = z.string().regex(/^[0-9a-f]{32}$/).safeParse(c.req.param("cycleId"));
      const include = z.literal("timing").optional().safeParse(c.req.query("include"));
      if (!id.success || !include.success) throw new AgentsError("invalid_request");
      return c.json(await services.waitGraph.getCycle(services.ownerId, id.data, include.data === "timing"));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "wait cycle");
    }
  });
  app.post("/wait-graph/edges", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const input = RegisterWaitEdgeRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ edge: await services.waitGraph.register(services.ownerId, input.data) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "wait register");
    }
  });
  app.post("/wait-graph/edges/:edgeId/renew", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      await services.waitGraph.renew(services.ownerId, edgeId(c));
      return c.json({ renewed: true });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "wait renew");
    }
  });
  app.delete("/wait-graph/edges/:edgeId", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      await services.waitGraph.release(services.ownerId, edgeId(c));
      return c.json({ released: true });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "wait release");
    }
  });
  return app;
}
