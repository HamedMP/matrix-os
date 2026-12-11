import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { NodeChildrenQuerySchema, NodeIdSchema, SpawnRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";
import { isTerminalTokenRequest } from "./terminal-caller.js";

/**
 * `POST /api/agents/spawn` and `GET /api/agents/nodes/:nodeId/children` (SPN-1, SPN-6, SPN-9).
 * The owner, or an agent in one of the owner's terminals (local token): an agent's own
 * pane is its parent, and it can never spawn as anyone else.
 */
export function createAgentsSpawnRoutes(context: AgentsRouteContext): Hono {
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

  app.post("/spawn", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const input = SpawnRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      // A pane that leaves `caller` out would spawn as the person: a root node, any parent, no depth limit.
      if (!input.data.caller && isTerminalTokenRequest(c)) throw new AgentsError("forbidden");
      const initiator = input.data.caller
        ? { kind: "agent" as const, tab: await context.callerPane(input.data.caller) }
        : { kind: "user" as const };
      // An agent names its parent only implicitly (its own pane).
      if (initiator.kind === "agent" && input.data.parentNodeId) throw new AgentsError("forbidden");
      return c.json(await services.spawn.spawn(services.ownerId, input.data, initiator));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "spawn");
    }
  });

  app.get("/nodes/:nodeId/children", async (c) => {
    try {
      const services = await context.authorize(c);
      const nodeId = NodeIdSchema.safeParse(c.req.param("nodeId"));
      const query = NodeChildrenQuerySchema.safeParse(c.req.query());
      if (!nodeId.success || !query.success) throw new AgentsError("invalid_request");
      const node = await services.spawn.get(services.ownerId, nodeId.data);
      return c.json({ node, children: await services.spawn.children(services.ownerId, nodeId.data, query.data.tree === "1") });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "node children");
    }
  });

  return app;
}
