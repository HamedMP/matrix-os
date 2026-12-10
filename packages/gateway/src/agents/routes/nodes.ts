import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  AGENT_REPLY_ACCEPT, LabelSendRequestSchema, NodeIdSchema, NodeSendRequestSchema, NodeStopRequestSchema, NoteAppendRequestSchema,
} from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";
import { isTerminalTokenRequest } from "./terminal-caller.js";
import { terminalAgentsError } from "../terminal-errors.js";

/**
 * Nodes (A4): list for child strips and Running, send to a child (MSG-1), stop,
 * shared notes (MSG-2/3), and label sends for agents. Agents act only as themselves.
 */
export function createAgentsNodeRoutes(context: AgentsRouteContext): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  const notesLimit = bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  const stopLimit = bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });

  async function body(c: Context): Promise<unknown> {
    try {
      return await c.req.json();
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

  app.get("/nodes", async (c) => {
    try {
      const services = await context.authorize(c);
      c.header("Cache-Control", "no-store");
      return c.json({ nodes: await services.nodes.list(services.ownerId, c.req.header("Accept") === AGENT_REPLY_ACCEPT) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "nodes list");
    }
  });

  app.post("/nodes/:nodeId/send", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = nodeId(c);
      const input = NodeSendRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      // An agent in a pane sends as itself, never as "you".
      if (!input.data.caller && isTerminalTokenRequest(c)) throw new AgentsError("forbidden");
      let from = { tabId: "you", name: "you" };
      if (input.data.caller) {
        const tab = await context.callerTab(input.data.caller);
        const sender = await services.spawn.forTab(services.ownerId, tab);
        from = { tabId: tab.tabId, name: sender?.name ?? "agent" };
      }
      await services.nodes.send(services.ownerId, id, input.data.text, from);
      return c.json({ sent: true });
    } catch (error: unknown) {
      // A blocked or finished pane is a 409 (it needs an answer, not a retry), as on the terminal routes.
      return agentsErrorResponse(c, terminalAgentsError(error), "node send");
    }
  });

  app.post("/children/send", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const input = LabelSendRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      const parent = await context.callerTab(input.data.caller);
      return c.json({ outcomes: await services.nodes.sendToLabelled(services.ownerId, parent, input.data.labels, input.data.text) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "label send");
    }
  });

  app.post("/nodes/:nodeId/stop", stopLimit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = nodeId(c);
      // The body is ignored (bodyLimit still bounds it); an empty or `{}` body is fine.
      const raw = await c.req.text();
      if (raw.trim() && !NodeStopRequestSchema.safeParse(JSON.parse(raw)).success) throw new AgentsError("invalid_request");
      await services.nodes.stop(services.ownerId, id);
      return c.json({ stopped: true });
    } catch (error: unknown) {
      return agentsErrorResponse(c, terminalAgentsError(error), "node stop");
    }
  });

  app.get("/nodes/:nodeId/notes", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json(await services.nodes.notes(services.ownerId, nodeId(c)));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "notes list");
    }
  });

  app.post("/nodes/:nodeId/notes", notesLimit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = nodeId(c);
      const input = NoteAppendRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      if (!input.data.caller && isTerminalTokenRequest(c)) throw new AgentsError("forbidden");
      let author = "you";
      if (input.data.caller) {
        const tab = await context.callerTab(input.data.caller);
        author = (await services.spawn.forTab(services.ownerId, tab))?.name ?? "agent";
      }
      return c.json({ note: await services.nodes.appendNote(services.ownerId, id, author, input.data.text) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "notes append");
    }
  });

  return app;
}
