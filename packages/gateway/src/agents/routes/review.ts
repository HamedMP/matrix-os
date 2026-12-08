import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { AddReviewCommentsRequestSchema, CreateReviewBatchRequestSchema, MarkAddressedRequestSchema, SendReviewBatchRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";

const IdSchema = z.string().uuid();

/** BRD-2 review batches: create, add (WS-5/WS-9 diff surfaces), send, and addressed (the agent, from its pane). */
export function createAgentsReviewRoutes(context: AgentsRouteContext): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  async function body(c: Context): Promise<unknown> {
    try {
      return await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new AgentsError("invalid_request");
      throw error;
    }
  }
  function id(c: Context, name: string): string {
    const parsed = IdSchema.safeParse(c.req.param(name));
    if (!parsed.success) throw new AgentsError("invalid_request");
    return parsed.data;
  }
  function parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new AgentsError("invalid_request");
    return parsed.data;
  }

  app.post("/review-batches", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json({ batch: await services.reviewBatches.create(services.ownerId, parse(CreateReviewBatchRequestSchema, await body(c))) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "review batch create");
    }
  });
  app.get("/review-batches/:batchId", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json({ batch: await services.reviewBatches.get(services.ownerId, id(c, "batchId")) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "review batch get");
    }
  });
  app.post("/review-batches/:batchId/comments", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const batchId = id(c, "batchId");
      const input = parse(AddReviewCommentsRequestSchema, await body(c));
      return c.json({ batch: await services.reviewBatches.add(services.ownerId, batchId, input.comments) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "review batch add");
    }
  });
  app.post("/review-batches/:batchId/send", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const batchId = id(c, "batchId");
      const input = parse(SendReviewBatchRequestSchema, await body(c));
      return c.json({ batch: await services.reviewBatches.send(services.ownerId, batchId, input.nodeIds) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "review batch send");
    }
  });
  app.post("/review-comments/:commentId/addressed", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const commentId = id(c, "commentId");
      const input = parse(MarkAddressedRequestSchema, await body(c));
      const tab = await context.callerTab(input.caller);
      return c.json({ batch: await services.reviewBatches.markAddressed(services.ownerId, commentId, tab, input.commit) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "review comment addressed");
    }
  });
  return app;
}
