import type { Context, Hono } from "hono";
import type { RequestPrincipal } from "../request-principal.js";
import type { CanonicalChatOrchestrator } from "./orchestrator.js";
import type { ChatRepository } from "./repository.js";
import { MasterChatRepository } from "./master-chat-repository.js";
import { createMasterChatRoutes } from "./master-chat-routes.js";
import { ChatForkRepository } from "./fork-repository.js";
import { ChatRewindRepository } from "./rewind-repository.js";
import { createChatBranchingRoutes } from "./branching-routes.js";
import { MemoryRepository } from "../memory/repository.js";
import { createMemoryRoutes } from "../memory/routes.js";
import { MemoryLearningService } from "../memory/learning.js";
import { createMemoryLearningRoutes } from "../memory/memory-learning-routes.js";
import { createMemoryPort } from "../memory/port.js";

export interface Ws5ChatRouteOptions {
  app: Hono;
  chatRepository: ChatRepository | null;
  /** Only its run cancel is used here (R2 "Stop and rewind"). */
  orchestrator: Pick<CanonicalChatOrchestrator, "cancelRun"> | null;
  getPrincipal(context: Context): RequestPrincipal;
  /** Flag source for the WS-5 gates; the process environment by default. */
  env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Every WS-5 (spec 2783) chat route, mounted with one line ahead of the canonical `/api/chats/:chatId`
 * routes so their literal segments (`master`, `fork`, `rewind`) are never parsed as Chat ids.
 */
export function registerWs5ChatRoutes(options: Ws5ChatRouteOptions): void {
  const { app, chatRepository, orchestrator, getPrincipal, env } = options;
  app.route("/", createMasterChatRoutes({
    repository: chatRepository ? new MasterChatRepository(chatRepository) : null,
    getPrincipal, env,
  }));
  app.route("/", createChatBranchingRoutes({
    fork: chatRepository ? new ChatForkRepository(chatRepository) : null,
    rewind: chatRepository ? new ChatRewindRepository(chatRepository) : null,
    ...(orchestrator ? { cancelRun: (owner, chatId, runId) => orchestrator.cancelRun(owner, chatId, runId) } : {}),
    getPrincipal, env,
  }));
  const memory = chatRepository ? new MemoryRepository(chatRepository.kysely as never) : null;
  app.route("/", createMemoryRoutes({ repository: memory, getPrincipal, env }));
  app.route("/", createMemoryLearningRoutes({
    learning: chatRepository && memory ? new MemoryLearningService(chatRepository.kysely as never, memory, env) : null,
    port: memory ? createMemoryPort(memory) : null,
    getPrincipal, env,
  }));
}
