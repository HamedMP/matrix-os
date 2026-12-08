import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HandoffRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";

/** ORC-2 handoffs: from the agent's own pane (local terminal token, caller-bound). */
export function createAgentsHandoffRoutes(context: AgentsRouteContext): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  app.post("/handoffs", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch (error: unknown) {
        if (error instanceof SyntaxError) throw new AgentsError("invalid_request");
        throw error;
      }
      const input = HandoffRequestSchema.safeParse(raw);
      if (!input.success) throw new AgentsError("invalid_request");
      const tab = await context.callerTab(input.data.caller);
      return c.json({ handoff: await services.handoffs.handoff(services.ownerId, tab, input.data) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "handoff");
    }
  });
  return app;
}
