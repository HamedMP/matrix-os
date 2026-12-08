import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { CanonicalChatIdSchema, MemoryItemSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { MATRIX_MCP_RUN_CONTEXT_KEY, type MatrixMcpRunContext } from "../chat/matrix-mcp-launch.js";
import { ws5GateEnabled } from "../chat/ws5-gates.js";
import type { ChatMemoryContextSource } from "./context-builder.js";
import { MemoryConflictError, MemoryNotStoredError } from "./errors.js";
import { MemoryRememberToolInputSchema, type MemoryLearningService } from "./learning.js";
import type { MemoryPort } from "./port.js";

const RecallSchema = z.object({ query: z.string().trim().max(200).optional(), limit: z.number().int().min(1).max(24).default(12) }).strict();
const ChatLearningSchema = z.object({ learning: z.enum(["on", "off"]), baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict();

function fail(context: Context, error: unknown) {
  if (error instanceof Error && error.name === "BodyLimitError") return context.json({ error: { code: "too_large", message: "Request body too large." } }, 413);
  if (isRequestPrincipalError(error)) {
    const mapped = mapRequestPrincipalError(error, "Memory request failed");
    if (mapped.log) console.error("[memory/learning] Request principal misconfigured:", error.name);
    return context.json(mapped.body, mapped.status);
  }
  if (error instanceof SyntaxError || (typeof error === "object" && error !== null && "issues" in error)) {
    return context.json({ error: { code: "invalid", message: "Invalid request." } }, 400);
  }
  if (error instanceof MemoryNotStoredError) return context.json({ stored: false, text: "Nothing was saved." });
  if (error instanceof MemoryConflictError) {
    return context.json({ error: { code: "conflict", message: "Changed elsewhere.", currentRevision: error.currentRevision } }, 409);
  }
  console.error("[memory/learning] Request failed:", error instanceof Error ? error.name : "UnknownError");
  return context.json({ error: { code: "unavailable", message: "Memory is unavailable right now. Try again." } }, 503);
}

/**
 * `memory_remember` / `memory_recall` (Matrix Core MCP, spec 2783 C2) and the "Remember this chat" switch (R16).
 * A chat run's scoped capability reaches only remember/recall; the switch is owner-session only.
 */
export function createMemoryLearningRoutes(options: {
  learning: MemoryLearningService | null;
  port: MemoryPort | null;
  recordMemoryUsage?: ChatMemoryContextSource["recordUsage"];
  getPrincipal(context: Context): RequestPrincipal;
  env?: Readonly<Record<string, string | undefined>>;
}): Hono {
  const routes = new Hono();
  const access = (context: Context) => {
    const owner = { type: "personal" as const, ownerId: options.getPrincipal(context).userId };
    if (!ws5GateEnabled("studio_v2_chat", options.env) || !options.learning || !options.port) throw new Error("MemoryLearningUnavailable");
    const run = context.get(MATRIX_MCP_RUN_CONTEXT_KEY as never) as MatrixMcpRunContext | undefined;
    // Chat grants name the canonical run. Core grants (Codex, OpenCode) name a session or turn, so a canonical chat
    // run's grant carries the chat it was issued for; only a Core session with no chat at all is a standalone owner tool.
    const chatRun = run?.runId && run.scope.startsWith("chat_") ? { runId: run.runId } : run?.chatId ? { chatId: run.chatId } : null;
    // Writing a memory needs an explicit action grant; Plan and read-only runs hold discovery grants.
    const mayRemember = !run || run.scope === "call" || run.scope === "chat_call";
    return { owner, run: chatRun, delegated: Boolean(run), mayRemember, learning: options.learning, port: options.port };
  };

  routes.post("/api/memory/remember", bodyLimit({ maxSize: 8 * 1024 }), async (context) => {
    try {
      const { owner, run, delegated, learning, mayRemember } = access(context);
      if (!mayRemember) return context.json({ error: { code: "forbidden", message: "This run cannot save memories." } }, 403);
      const outcome = await learning.remember(owner, run, MemoryRememberToolInputSchema.parse(await context.req.json()), delegated);
      if (!outcome.stored) return context.json({ stored: false, reason: outcome.reason, text: outcome.text });
      const text = outcome.state === "active" ? "Remembered. The owner can change it any time in Memory."
        : "Saved as a suggestion. The owner decides whether Matrix keeps it.";
      if (delegated) return context.json({ stored: true, state: outcome.state, text });
      return context.json({ stored: true, created: outcome.created, state: outcome.state, item: MemoryItemSchema.parse(outcome.item), text });
    } catch (error: unknown) { return fail(context, error); }
  });

  routes.post("/api/memory/recall", bodyLimit({ maxSize: 2 * 1024 }), async (context) => {
    try {
      const { owner, run, learning, port } = access(context);
      const input = RecallSchema.parse(await context.req.json());
      // Search and browse share one scope filter: private never reaches a shared chat, other projects never leak.
      // A chat run's recall reads under the chat lock and marks the run when it hands over private memory, which
      // fences sharing the chat until the run ends; the owner's own (chat-less) recall sees everything.
      const recalled = run ? await learning.recallForRun(owner, run, { limit: input.limit, ...(input.query ? { query: input.query } : {}) })
        : { items: await port.recallForConsumer(owner, { kind: "chat", shared: false, ...(input.query ? { query: input.query } : {}) }, input.limit) };
      const items = recalled.items;
      if (recalled.chatId) options.recordMemoryUsage?.(items.map((item) => item.id), recalled.chatId);
      return context.json({ memories: items.map((item) => ({ id: item.id, content: item.content, kind: item.kind, pinned: item.pinned })) });
    } catch (error: unknown) { return fail(context, error); }
  });

  routes.get("/api/chats/:chatId/memory-learning", async (context) => {
    try {
      const { owner, learning } = access(context);
      const state = await learning.chatLearning(owner, CanonicalChatIdSchema.parse(context.req.param("chatId")));
      if (!state) return context.json({ error: { code: "not_found", message: "Chat not found." } }, 404);
      return context.json(state);
    } catch (error: unknown) { return fail(context, error); }
  });

  routes.patch("/api/chats/:chatId/memory-learning", bodyLimit({ maxSize: 4 * 1024 }), async (context) => {
    try {
      const { owner, learning, delegated } = access(context);
      if (delegated) return context.json({ error: { code: "forbidden", message: "Only the owner can change this." } }, 403);
      const input = ChatLearningSchema.parse(await context.req.json());
      const next = await learning.setChatLearning(owner, CanonicalChatIdSchema.parse(context.req.param("chatId")), input.learning, input.baseRevision);
      if (!next) return context.json({ error: { code: "not_found", message: "Chat not found." } }, 404);
      return context.json(next);
    } catch (error: unknown) { return fail(context, error); }
  });
  return routes;
}
