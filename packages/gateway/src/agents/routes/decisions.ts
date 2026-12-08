import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { AskDecisionRequestSchema, ChooseDecisionRequestSchema, DECISION_AWAIT_MAX_MS } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import { terminalAgentsError } from "../terminal-errors.js";
import type { AgentsRouteContext } from "./context.js";

const DecisionIdSchema = z.string().uuid();
const AwaitQuerySchema = z.coerce.number().int().min(0).max(DECISION_AWAIT_MAX_MS);

/** ORC-3 decision gates: ask (owner or the asking pane), read, wait, and choose (a person only). */
export function createAgentsDecisionRoutes(context: AgentsRouteContext): Hono {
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
  function decisionId(c: Context): string {
    const parsed = DecisionIdSchema.safeParse(c.req.param("decisionId"));
    if (!parsed.success) throw new AgentsError("invalid_request");
    return parsed.data;
  }

  app.post("/decisions", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const input = AskDecisionRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      const asker = input.data.caller ? { kind: "pane" as const, ...(await context.callerTab(input.data.caller)) } : { kind: "owner" as const };
      return c.json({ decision: await services.decisions.ask(services.ownerId, input.data, asker) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "decision ask");
    }
  });
  app.get("/decisions/:decisionId", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json({ decision: await services.decisions.get(services.ownerId, decisionId(c)) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "decision get");
    }
  });
  app.get("/decisions/:decisionId/await", async (c) => {
    try {
      const services = await context.authorize(c);
      const id = decisionId(c);
      const timeout = AwaitQuerySchema.safeParse(c.req.query("timeoutMs") ?? DECISION_AWAIT_MAX_MS);
      if (!timeout.success) throw new AgentsError("invalid_request");
      return c.json({ decision: await services.decisions.await(services.ownerId, id, timeout.data, c.req.raw.signal) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "decision await");
    }
  });
  app.post("/decisions/:decisionId/choose", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = decisionId(c);
      // The person decides; an agent never picks for them (same rule as approvals, APR-6).
      if (!context.isHuman(c)) throw new AgentsError("forbidden");
      const input = ChooseDecisionRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json(await services.decisions.choose(services.ownerId, id, input.data));
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "decision choose");
    }
  });
  return app;
}
