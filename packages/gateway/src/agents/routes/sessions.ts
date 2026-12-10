import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { TerminalRefSchema, TerminalTabSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { NodeIdSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";
import { terminalAgentsError } from "../terminal-errors.js";

const RenameSchema = z.object({ name: z.string().trim().min(1).max(64).regex(/^[^\u0000-\u001f\u007f]+$/), baseRevision: z.number().int().min(1) }).strict();
const PinSchema = z.object({ pinned: z.boolean(), baseRevision: z.number().int().min(1) }).strict();
const ArchiveSchema = z.object({ confirmStop: z.boolean().default(false) }).strict();
const ArchiveTerminalSchema = TerminalRefSchema.extend({
  incarnation: TerminalTabSchema.shape.incarnation.unwrap(),
  confirmStop: z.boolean().default(false),
}).strict();
const ArchivedQuerySchema = z.object({ before: z.string().max(480).optional() }).strict();

/** `agents.sessions.*` (SES-1, SES-2): the agent-session menu. Owner only; never a local-token or agent caller. */
export function createAgentsSessionRoutes(context: AgentsRouteContext): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  const small = bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  async function body(c: Context): Promise<unknown> {
    const raw = await c.req.text();
    if (!raw.trim()) return {};
    try {
      return JSON.parse(raw);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new AgentsError("invalid_request");
      throw error;
    }
  }
  function nodeId(c: Context): string {
    const parsed = NodeIdSchema.safeParse(c.req.param("nodeId"));
    if (!parsed.success) throw new AgentsError("invalid_request");
    return parsed.data;
  }
  const human = async (c: Context) => {
    const services = await context.authorize(c);
    if (!context.isHuman(c)) throw new AgentsError("forbidden");
    return services;
  };

  app.get("/sessions/archived", async (c) => {
    try {
      const services = await context.authorize(c);
      const query = ArchivedQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new AgentsError("invalid_request");
      return c.json(await services.sessions.listArchived(services.ownerId, query.data.before));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "sessions archived");
    }
  });
  app.post("/sessions/:nodeId/rename", limit, async (c) => {
    try {
      const services = await human(c);
      const input = RenameSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ node: await services.sessions.rename(services.ownerId, nodeId(c), input.data.name, input.data.baseRevision) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "session rename");
    }
  });
  app.post("/sessions/:nodeId/pin", limit, async (c) => {
    try {
      const services = await human(c);
      const input = PinSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ node: await services.sessions.pin(services.ownerId, nodeId(c), input.data.pinned, input.data.baseRevision) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "session pin");
    }
  });
  app.post("/sessions/archive-terminal", small, async (c) => {
    try {
      const services = await human(c);
      const input = ArchiveTerminalSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ node: await services.sessions.archiveTerminal(services.ownerId, input.data) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "session archive terminal");
    }
  });
  app.post("/sessions/:nodeId/archive", small, async (c) => {
    try {
      const services = await human(c);
      const input = ArchiveSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ node: await services.sessions.archive(services.ownerId, nodeId(c), input.data.confirmStop) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "session archive");
    }
  });
  app.post("/sessions/:nodeId/restore", small, async (c) => {
    try {
      const services = await human(c);
      return c.json({ node: await services.sessions.restore(services.ownerId, nodeId(c)) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "session restore");
    }
  });
  app.post("/sessions/:nodeId/stop", small, async (c) => {
    try {
      const services = await human(c);
      await services.nodes.stop(services.ownerId, nodeId(c));
      return c.json({ stopped: true });
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "session stop");
    }
  });
  app.delete("/sessions/:nodeId", small, async (c) => {
    try {
      const services = await human(c);
      await services.sessions.remove(services.ownerId, nodeId(c));
      return c.json({ deleted: true });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "session delete");
    }
  });
  return app;
}
