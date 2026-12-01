/**
 * Factory conversation (spec 2730 "Talking to employees"): the thread service,
 * delivery to agents, respond-step events, card chat factory mode and the
 * Control Tower and GitHub channels. `createFactoryConversation` builds them
 * for the main computer; the integrator binds the coordinator with
 * `setCoordinator`, registers the Slack and Linear adapters with
 * `threads.registerAdapter`, and mounts `deliverHandlers` on the deliver route.
 */
import type { Kysely } from "kysely";
import { FactoryError, type FactoryErrorCode } from "@matrix-os/contracts/factory";
import type { ChatDatabase } from "../../chat/database.js";
import type { CoordinatorThreadsPort, FactoryCard, FactoryPrEvent, FactoryReworkInput } from "../coordinator/types.js";
import type { FactoryRegistry } from "../files/registry.js";
import type { FactoryDeliverHandlers, FactoryRelay } from "../relay/types.js";
import type { FactoryRepository } from "../store/repository.js";
import type { FactoryDb } from "../store/schema.js";
import { createControlTowerMessages, createControlTowerThreadAdapter } from "./adapters/control-tower.js";
import { createGithubCommentPoster, createGithubThreadAdapter, createGithubThreadIntake, type GithubTokenSource } from "./adapters/github.js";
import { createFactoryChatMode, type ChatOutboxWriter, type FactoryChatMode } from "./chat-mode.js";
import { createFactoryAgentDelivery } from "./delivery.js";
import { createFactoryMembership, type FactoryMemberDirectory } from "./membership.js";
import { createRespondContextSource } from "./respond-context.js";
import { createRespondEventHandler } from "./respond-events.js";
import { createFactoryThreads, type FactoryThreads } from "./thread-service.js";
import type { ThreadCoordinatorPort, ThreadEventsSink } from "./types.js";

export * from "./types.js";
export { createFactoryThreads, type FactoryThreads } from "./thread-service.js";
export { createFactoryAgentDelivery, type FactoryAgentDelivery } from "./delivery.js";
export { createFactoryMembership, agentMessageLabel, type FactoryMemberDirectory, type FactoryMembership, type FactoryIdentity } from "./membership.js";
export { createRespondEventHandler, type RespondEventHandler } from "./respond-events.js";
export { createRespondContextSource, buildThreadDigest, type RespondContextSource } from "./respond-context.js";
export { createFactoryChatMode, FACTORY_CHAT_NOT_DELIVERED, FACTORY_CHAT_RATE_LIMITED, FACTORY_CHAT_TEXT_ONLY, FACTORY_MODE_NOTICE, type FactoryChatMode } from "./chat-mode.js";
export { createControlTowerMessages, createControlTowerThreadAdapter, type ControlTowerCaller } from "./adapters/control-tower.js";
export { createGithubCommentPoster, createGithubThreadAdapter, createGithubThreadIntake, type GithubTokenSource } from "./adapters/github.js";

/** The coordinator-facing port, so the coordinator mirrors through the thread service. */
export function asCoordinatorThreadsPort(threads: FactoryThreads): CoordinatorThreadsPort {
  const failure: Record<string, [FactoryErrorCode, number]> = {
    not_found: ["not_found", 404], rate_limited: ["rate_limited", 429], payload_too_large: ["payload_too_large", 413], dropped_own_event: ["invalid_request", 400],
  };
  return {
    openRunThread: (run, card) => threads.openRunThread(run, card),
    postFactoryMessage: (threadId, body, options) => threads.postFactoryMessage(threadId, body, options),
    async receiveMessage(input) {
      const result = await threads.receiveMessage(input);
      if (!result.ok) {
        const [code, status] = failure[result.code] ?? ["invalid_request", 400];
        throw new FactoryError(code, status);
      }
      return { messageId: result.message.id, duplicate: result.duplicate };
    },
  };
}

export interface FactoryConversationOptions {
  store: FactoryRepository;
  db: FactoryDb;
  relay: FactoryRelay;
  registry: Pick<FactoryRegistry, "getRole" | "getFactory">;
  members: FactoryMemberDirectory;
  cards?: { getCard(taskId: string): Promise<FactoryCard | null> };
  events?: ThreadEventsSink;
  /** Card chat factory mode; omitted when the chat repository is not available. */
  chat?: { chatDb: Kysely<ChatDatabase>; chatOutbox?: ChatOutboxWriter };
  /** GitHub PR comments in and replies out; omitted until the factory GitHub app is set up. */
  github?: { tokens: GithubTokenSource; appLogins: readonly string[]; apiBase?: string; fetchImpl?: typeof fetch };
  /** Authors the factory owns in other channels (Slack bot user, Linear app actor). */
  isOwnAuthor?: (author: string) => boolean;
  log?: (message: string, error?: unknown) => void;
}

/** The coordinator as the conversation needs it (thread commands, respond actions, PR changes). */
export type ConversationCoordinator = ThreadCoordinatorPort & { onPrEvent?(event: FactoryPrEvent): Promise<unknown> };

export interface FactoryConversation {
  threads: FactoryThreads;
  respond: ReturnType<typeof createRespondEventHandler>;
  chatMode: FactoryChatMode | null;
  controlTower: ReturnType<typeof createControlTowerMessages>;
  coordinatorThreads: CoordinatorThreadsPort;
  /** Handlers for the coordinator's deliver route (`github.event`). */
  deliverHandlers: FactoryDeliverHandlers;
  setCoordinator(coordinator: ConversationCoordinator | null): void;
  start(intervalMs?: number): void;
  stop(): Promise<void>;
}

export function createFactoryConversation(options: FactoryConversationOptions): FactoryConversation {
  let coordinator: ConversationCoordinator | null = null;
  const membership = createFactoryMembership(options.members, options.log);
  const delivery = createFactoryAgentDelivery({
    store: options.store, db: options.db, relay: options.relay,
    respondContext: createRespondContextSource({ store: options.store, registry: options.registry, cards: options.cards }),
    onIntervention: async (runId) => { await coordinator?.noteIntervention?.(runId); },
    log: options.log,
  });
  const threads = createFactoryThreads({ store: options.store, delivery, events: options.events, isOwnAuthor: options.isOwnAuthor, log: options.log });
  threads.registerAdapter(createControlTowerThreadAdapter());
  const chatMode = options.chat
    ? createFactoryChatMode({ store: options.store, threads, chatDb: options.chat.chatDb, chatOutbox: options.chat.chatOutbox, membership, log: options.log })
    : null;
  if (chatMode) threads.registerAdapter(chatMode.adapter);
  const deliverHandlers: FactoryDeliverHandlers = {};
  if (options.github) {
    const poster = createGithubCommentPoster({ tokens: options.github.tokens, apiBase: options.github.apiBase, fetchImpl: options.github.fetchImpl, log: options.log });
    threads.registerAdapter(createGithubThreadAdapter({ store: options.store, registry: options.registry, poster }));
    const intake = createGithubThreadIntake({
      store: options.store, db: options.db, threads, registry: options.registry, membership, appLogins: options.github.appLogins,
      coordinator: () => coordinator && {
        requestRework: (runId: string, input: FactoryReworkInput) => coordinator!.requestRework(runId, input),
        onPrEvent: coordinator.onPrEvent?.bind(coordinator),
      },
      log: options.log,
    });
    deliverHandlers["github.event"] = (message) => intake.handle(message);
  }
  return {
    threads,
    respond: createRespondEventHandler(threads, { db: options.db }),
    chatMode,
    controlTower: createControlTowerMessages({ store: options.store, threads }),
    coordinatorThreads: asCoordinatorThreadsPort(threads),
    deliverHandlers,
    setCoordinator(next) {
      coordinator = next;
      threads.setCoordinator(next);
    },
    start: (intervalMs) => threads.start(intervalMs),
    stop: () => threads.stop(),
  };
}
