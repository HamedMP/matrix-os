import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  ApprovalAppliedRequestSchema, ApprovalIdSchema, ApprovalPaneResolvedRequestSchema, AwaitApprovalQuerySchema,
  DecideApprovalRequestSchema, RegisterApprovalRequestSchema, RevokeApprovalRequestSchema,
} from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";

const HARNESS_TITLE = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" } as const;

/**
 * `/api/agents/approvals*` (APR-1..7). Register, await, applied and pane-resolved are
 * for the bridge inside the tab that raised the approval (local terminal token). The
 * runtime resolves the caller's pane to a tab and its incarnation; await and applied also
 * need the request id that hook registered with, and pane-resolved the agent session, so a
 * pane cannot read, apply or clear another pane's approval. Decision is human only (APR-6).
 */
export function createAgentsApprovalRoutes(context: AgentsRouteContext): Hono {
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
  function approvalId(c: Context): string {
    const parsed = ApprovalIdSchema.safeParse(c.req.param("approvalId"));
    if (!parsed.success) throw new AgentsError("invalid_request");
    return parsed.data;
  }

  app.post("/approvals", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const input = RegisterApprovalRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      const tab = await context.callerPane(input.data.caller);
      return c.json({ approval: await services.approvals.register(services.ownerId, { ...tab, title: HARNESS_TITLE[input.data.harness] }, input.data) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "approval register");
    }
  });

  // `agents.approvals.get`: what the card shows and binds its decision to (APR-2).
  app.get("/approvals/:approvalId", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json({ approval: await services.approvals.get(services.ownerId, approvalId(c)) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "approval get");
    }
  });

  app.get("/approvals/:approvalId/await", async (c) => {
    try {
      const services = await context.authorize(c);
      const id = approvalId(c);
      const query = AwaitApprovalQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new AgentsError("invalid_request");
      const tab = await context.callerPane({ sessionName: query.data.sessionName, paneId: query.data.paneId });
      return c.json(await services.approvals.await(services.ownerId, id, { ...tab, requestId: query.data.requestId }, query.data.timeoutMs, c.req.raw.signal));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "approval await");
    }
  });

  app.post("/approvals/:approvalId/decision", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      // APR-6: the local terminal token, agent bearers and CLI tokens are never human.
      if (!context.isHuman(c)) throw new AgentsError("forbidden");
      const id = approvalId(c);
      const request = DecideApprovalRequestSchema.safeParse(await body(c));
      if (!request.success) throw new AgentsError("invalid_request");
      return c.json(await services.approvals.decide(services.ownerId, id, request.data, { kind: "human", via: "studio", device: request.data.device }));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "approval decision");
    }
  });

  app.post("/approvals/:approvalId/revoke", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      if (!context.isHuman(c)) throw new AgentsError("forbidden");
      const id = approvalId(c);
      const request = RevokeApprovalRequestSchema.safeParse(await body(c));
      if (!request.success) throw new AgentsError("invalid_request");
      return c.json({ approval: await services.approvals.revoke(services.ownerId, id, request.data, { kind: "human", via: "studio", device: request.data.device }) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "approval revoke");
    }
  });

  app.post("/approvals/:approvalId/applied", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = approvalId(c);
      const input = ApprovalAppliedRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      const tab = await context.callerPane(input.data.caller);
      return c.json({ approval: await services.approvals.applied(services.ownerId, id, { ...tab, requestId: input.data.requestId }, input.data.revision) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "approval applied");
    }
  });

  app.post("/approvals/pane-resolved", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const input = ApprovalPaneResolvedRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      const tab = await context.callerPane(input.data.caller);
      return c.json({ resolved: await services.approvals.paneResolved(services.ownerId, tab, input.data.sessionGeneration) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "approval pane resolved");
    }
  });

  return app;
}
