import type { Context, Hono } from "hono";
import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import type { CanonicalChatOrchestrator } from "./orchestrator.js";
import type { ChatRepository } from "./repository.js";
import { MasterChatRepository } from "./master-chat-repository.js";
import { createMasterChatRoutes } from "./master-chat-routes.js";
import { ChatForkRepository } from "./fork-repository.js";
import { ChatRewindRepository } from "./rewind-repository.js";
import { createChatBranchingRoutes } from "./branching-routes.js";
import { createChatApprovalDiffRoutes, type ApprovalDiffOptions } from "./approval-diff-routes.js";
import { ChatDefaultsRepository } from "./chat-defaults-repository.js";
import { createChatDefaultsRoutes } from "./chat-defaults-routes.js";
import { MemoryRepository } from "../memory/repository.js";
import { createMemoryRoutes } from "../memory/routes.js";
import { MemoryLearningService } from "../memory/learning.js";
import { createMemoryLearningRoutes } from "../memory/memory-learning-routes.js";
import { createMemoryPort } from "../memory/port.js";
import type { ChatMemoryContextSource } from "../memory/context-builder.js";

export interface Ws5ChatRouteOptions {
  app: Hono;
  chatRepository: ChatRepository | null;
  /** Run cancellation and queue controls for R2 "Stop and rewind". */
  orchestrator: Pick<CanonicalChatOrchestrator, "cancelRun" | "holdQueuedDispatch"> | null;
  recordMemoryUsage?: ChatMemoryContextSource["recordUsage"];
  approvalDiff?: ApprovalDiffOptions;
  getPrincipal(context: Context): RequestPrincipal;
  /** Flag source for the WS-5 gates; the process environment by default. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Provider V3 chat catalog: Chat defaults writes are checked against it (D61). */
  providerCatalog?: { getCatalog(principal: RequestPrincipal): Promise<CanonicalProviderCatalog> } | null;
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
    execution: orchestrator ?? undefined,
    getPrincipal, env,
  }));
  app.route("/", createChatApprovalDiffRoutes({ options: options.approvalDiff, getPrincipal, env }));
  const memory = chatRepository ? new MemoryRepository(chatRepository.kysely as never) : null;
  app.route("/", createMemoryRoutes({ repository: memory, getPrincipal, env }));
  app.route("/", createChatDefaultsRoutes({ repository: chatRepository ? new ChatDefaultsRepository(chatRepository.kysely as never) : null,
    getPrincipal, env, providerCatalog: options.providerCatalog ?? null }));
  app.route("/", createMemoryLearningRoutes({
    learning: chatRepository && memory ? new MemoryLearningService(chatRepository, memory, env) : null,
    port: memory ? createMemoryPort(memory) : null,
    getPrincipal, env, recordMemoryUsage: options.recordMemoryUsage,
  }));
}
