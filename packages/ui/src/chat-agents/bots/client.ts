import { createRoutineOriginClient, type RoutineOriginClient, type RoutineOriginRequestOptions } from "../../chat/routine-origin-client.js";
import { ROUTINE_DESTINATION_PATH, RoutineDestinationViewSchema, RoutineCliRememberTargetSchema, RoutineCliResetTargetSchema } from "@matrix-os/contracts/routine-destination";
import type { RoutineDestinationClient } from "../../routine-destination/use-routine-destination.js";
import { CreateManagedCustomBotRequestSchema, RecoverManagedCustomBotRequestSchema, type CreateManagedCustomBotRequest } from "@matrix-os/contracts";
import {createBotConnectionClient, type BotConnectionClient} from "./provider-connections-client.js";
import {
  BotChatBindingResponseSchema, BotAuthorityViewSchema, BotDirectChatResponseSchema, BotGrantIdSchema, BotInteractionIdSchema, BotInteractionSchema,
  BotMemoryItemIdSchema, BotMemoryMutationRequestSchema, BotMemoryMutationResponseSchema,
  BotResourceGrantCreateResponseSchema, BotResourceGrantCreateSchema, BotResourceGrantIdSchema,
  BotResourceGrantListSchema, BotResourceGrantRevokeResponseSchema, BotResourceGrantRevokeSchema,
  BotRecipeRefSchema, BotRecipeSetupContextSchema, BotRecipeListResponseSchema, BotTaskListResponseSchema, CanonicalChatIdSchema, ChatAgentIdSchema,
  InstantiateBotRequestSchema, InstantiateBotResponseSchema, ResolveBotInteractionRequestSchema,
  ResolveBotInteractionResponseSchema, RevokeBotGrantResponseSchema,
  type BotAuthorityView, type BotInteraction, type BotMemoryMutationRequest,
  type BotRecipeRef, type BotRecipeSetupContext, type BotRecipeSummary, type BotTaskSummary, type InstantiateBotRequest, type InstantiateBotResponse,
  type ResolveBotInteractionRequest, type ResolveBotInteractionResponse,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { safeHttpStatus } from "../safe-http-status.js";
import { botCreationFailureReason, type BotCreationFailureReason } from "../creation-error.js";

import { createBotRoutineClient, type BotRoutineClient } from "./routine-client.js";
import type { BotResourceGrantsClient } from "./BotResourceGrantsPanel.js";

type BotRequest = (path: string, method: "GET" | "POST" | "DELETE", body?: unknown, options?: RoutineOriginRequestOptions) => Promise<unknown>;

const safeMessages: Record<number, string> = {
  400: "The request is invalid.",
  401: "Sign in and try again.",
  403: "You do not have access to this bot.",
  404: "This bot item could not be found.",
  409: "This changed since you loaded it. Refresh and try again.",
  410: "This request has expired.",
  429: "You have reached the bot limit.",
  503: "Bots are temporarily unavailable.",
};
const fallbackMessage = "Bots are temporarily unavailable.";

export class BotClientError extends Error {
  constructor(readonly status: number | null, message: string, readonly reason?: BotCreationFailureReason) {
    super(message);
    this.name = "BotClientError";
  }
}

function safeError(error: unknown): BotClientError {
  const status = safeHttpStatus(error)
    ?? (typeof error === "object" && error !== null && "category" in error && error.category === "unauthorized" ? 401 : null);
  return new BotClientError(status, status === null ? fallbackMessage : safeMessages[status] ?? fallbackMessage, botCreationFailureReason(error));
}

export interface BotClient extends Partial<BotConnectionClient> {
  routineOrigin?: RoutineOriginClient;
  routines?: BotRoutineClient;
  routineDestination?: RoutineDestinationClient;
  resourceGrants?: BotResourceGrantsClient;
  ensureDirectChat(agentId: string): Promise<string | null>;
  directChat(agentId: string): Promise<string | null>;
  directBot(chatId: string): Promise<string | null>;
  recipes(): Promise<BotRecipeSummary[]>;
  recipeSetupContext?(ref: BotRecipeRef): Promise<BotRecipeSetupContext>;
  createCustom?(input: CreateManagedCustomBotRequest): Promise<InstantiateBotResponse>;
  recoverManagedCustom?(agentId: string, input: { baseRevision: number }): Promise<InstantiateBotResponse>;
  instantiate(input: InstantiateBotRequest): Promise<InstantiateBotResponse>;
  interactions(chatId: string): Promise<BotInteraction[]>;
  tasks(chatId: string): Promise<BotTaskSummary[]>;
  resolve(chatId: string, interactionId: string, input: ResolveBotInteractionRequest): Promise<ResolveBotInteractionResponse>;
  authority(agentId: string): Promise<BotAuthorityView>;
  revoke(agentId: string, grantId: string): Promise<void>;
  memory(agentId: string, itemId: string, action: "confirm" | "forget", input: BotMemoryMutationRequest): Promise<void>;
}

/** All responses are parsed and all failures become fixed, client-safe copy. */
export function createBotClient(request: BotRequest): BotClient {
  const call = async <T>(path: string, method: "GET" | "POST" | "DELETE", schema: z.ZodType<T>, body?: unknown, signal?: AbortSignal): Promise<T> => {
    try {
      return schema.parse(await (signal ? request(path, method, body, { signal }) : request(path, method, body)));
    } catch (error: unknown) {
      throw safeError(error);
    }
  };
  const agentPath = (agentId: string) => `/api/chat-agents/${encodeURIComponent(ChatAgentIdSchema.parse(agentId))}`;
  const resourcePath = (agentId: string) => `${agentPath(agentId)}/resource-grants`;
  const chatPath = (chatId: string) => `/api/chats/${encodeURIComponent(CanonicalChatIdSchema.parse(chatId))}`;
  return {
    routineOrigin: createRoutineOriginClient(request),
    routineDestination: {
      get: signal => call(ROUTINE_DESTINATION_PATH, "GET", RoutineDestinationViewSchema, undefined, signal),
      remember: (input, signal) => call(ROUTINE_DESTINATION_PATH, "POST", RoutineDestinationViewSchema, RoutineCliRememberTargetSchema.parse(input), signal),
      reset: (input, signal) => call(`${ROUTINE_DESTINATION_PATH}/reset`, "POST", RoutineDestinationViewSchema, RoutineCliResetTargetSchema.parse(input), signal),
    },
    ...createBotConnectionClient((path, method, body) => request(path, method, body)),
    resourceGrants: {
      list: (agentId) => call(`${resourcePath(agentId)}?pilotReview=1`, "GET", BotResourceGrantListSchema),
      grant: (agentId, candidateId) => call(resourcePath(agentId), "POST", BotResourceGrantCreateResponseSchema,
        BotResourceGrantCreateSchema.parse({ candidateId })),
      revoke: (agentId, grantId, baseRevision) => call(
        `${resourcePath(agentId)}/${encodeURIComponent(BotResourceGrantIdSchema.parse(grantId))}`,
        "DELETE", BotResourceGrantRevokeResponseSchema, BotResourceGrantRevokeSchema.parse({ baseRevision })),
    },
    routines: createBotRoutineClient((path, method, body) => call(path, method, z.unknown(), body)),
    ensureDirectChat: async (agentId) => (await call(`${agentPath(agentId)}/direct-chat`, "POST", BotChatBindingResponseSchema, {})).chatId,
    directChat: async (agentId) => (await call(`${agentPath(agentId)}/direct-chat`, "GET", BotChatBindingResponseSchema)).chatId,
    directBot: async (chatId) => (await call(`${chatPath(chatId)}/bot`, "GET", BotDirectChatResponseSchema)).agentId,
    recipes: async () => (await call("/api/chat-agents/bot-recipes", "GET", BotRecipeListResponseSchema)).recipes,
    recipeSetupContext: async (ref) => {
      const { recipeId, version } = BotRecipeRefSchema.parse(ref);
      const context = await call(`/api/chat-agents/bot-recipes/${encodeURIComponent(recipeId)}/${encodeURIComponent(version)}/setup-context`, "GET", BotRecipeSetupContextSchema);
      if (context.recipeId !== recipeId || context.version !== version) throw new BotClientError(null, fallbackMessage);
      return context;
    },
    createCustom: (input) => call("/api/chat-agents/managed-custom", "POST", InstantiateBotResponseSchema, CreateManagedCustomBotRequestSchema.parse(input)),
    recoverManagedCustom: (agentId, input) => call(`${agentPath(agentId)}/recover-managed-custom`, "POST", InstantiateBotResponseSchema, RecoverManagedCustomBotRequestSchema.parse(input)),
    instantiate: (input) => call("/api/chat-agents/instantiate", "POST", InstantiateBotResponseSchema, InstantiateBotRequestSchema.parse(input)),
    interactions: async (chatId) => (await call(`${chatPath(chatId)}/interactions?includeRecovery=true`, "GET", z.object({ interactions: z.array(BotInteractionSchema).max(32) }).strict())).interactions,
    tasks: async (chatId) => (await call(`${chatPath(chatId)}/bot-tasks?includeRunIds=true`, "GET", BotTaskListResponseSchema)).tasks,
    resolve: (chatId, interactionId, input) => call(
      `${chatPath(chatId)}/interactions/${encodeURIComponent(BotInteractionIdSchema.parse(interactionId))}/resolve?includeRecovery=true`,
      "POST", ResolveBotInteractionResponseSchema, ResolveBotInteractionRequestSchema.parse(input)),
    authority: (agentId) => call(`${agentPath(agentId)}/authority`, "GET", BotAuthorityViewSchema),
    revoke: async (agentId, grantId) => {
      await call(`${agentPath(agentId)}/grants/${encodeURIComponent(BotGrantIdSchema.parse(grantId))}`, "DELETE", RevokeBotGrantResponseSchema);
    },
    memory: async (agentId, itemId, action, input) => {
      await call(`${agentPath(agentId)}/memory/${encodeURIComponent(BotMemoryItemIdSchema.parse(itemId))}/${action}`,
        "POST", BotMemoryMutationResponseSchema, BotMemoryMutationRequestSchema.parse(input));
    },
  };
}
