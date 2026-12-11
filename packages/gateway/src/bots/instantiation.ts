/**
 * Recipe bot creation (spec 536, data-model.md `bot_operations`). One
 * request moves an operation `reserved` -> `file_created` -> `active`:
 *
 * 1. Transaction 1 reserves the operation, fixing the bot and chat IDs.
 * 2. Under the owner lock, the definition file is created exclusively, then
 *    the workspace; the operation becomes `file_created`.
 * 3. Transaction 2 creates the chat, binds it as the bot's direct chat, and
 *    marks the operation `active`.
 *
 * Files and the database cannot share a transaction. A crash leaves a
 * reserved operation or a definition without a chat; both are finished
 * later with the same IDs, by a retried request or by reconciliation.
 * Nothing is dispatched until the operation is active, and an existing bot
 * is never deleted or replaced to repair one.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { lstat, opendir } from "node:fs/promises";
import {
  CreateManagedCustomBotRequestSchema, MANAGED_CUSTOM_BOT_RECIPE_REF,
  CreateChatAgentRequestSchema,
  InstantiateBotRequestSchema,
  InstantiateBotResponseSchema,
  type ChatAgent,
  type InstantiateBotRequest,
  type InstantiateBotResponse,
} from "@matrix-os/contracts";
import { ChatAgentStoreError, type ChatAgentStore } from "../chat/agent-store.js";
import { botWorkspacePath, createBotWorkspace } from "../chat/bot-workspace-root.js";
import type { ChatRepository } from "../chat/repository.js";
import type { Kysely } from "kysely";
import type { ChatDatabase } from "../chat/database.js";
import type { OwnerBotDatabase } from "./database.js";
import { BotRecipeCatalogError, type BotRecipeCatalog } from "./recipe-catalog.js";
import { createBotBindingsRepository } from "./repositories/bindings.js";
import { createBotOperationsRepository, type BotOperation } from "./repositories/operations.js";
import { BotStateError, type BotExecutor } from "./repositories/shared.js";
import { MATRIX_BOT_SELECTION } from "./selection.js";
import { ROUTINE_DIRECT_CHAT_RECIPE_REF } from "./routine-direct-chat-identity.js";
import {
  isManagedCustomOperationRequestId, isManagedCustomRecoveryRequestId, managedCustomHatchRequestId, managedCustomOperationRequestId,
} from "./custom-creation-authority.js";
import { configuredCatalogProcedure, ManagedCustomDefinitionError, resolveManagedCustomDefinition } from "./custom-definition.js";
import type { OwnerPersonalityConfig } from "./owner-personality.js";
import type { ChatAgentRecipeResolver } from "../chat/agent-recipe.js";

export type BotInstantiationErrorCode = "invalid_request" | "conflict" | "rate_limited" | "unavailable";
export type BotCreationFailureReason = "prompt_too_large" | "unsupported_skill";

/** Allowlisted failures; the route maps each to one status and a generic message. */
export class BotInstantiationError extends Error {
  constructor(readonly code: BotInstantiationErrorCode, readonly reason?: BotCreationFailureReason) {
    super(`Bot instantiation failed: ${code}`);
    this.name = "BotInstantiationError";
  }
}

/** Another request moved the same creation forward first. Internal only. */
class ConcurrentCreationError extends Error {
  constructor() {
    super("Bot creation advanced concurrently");
    this.name = "ConcurrentCreationError";
  }
}

const CONCURRENT_WAIT_ATTEMPTS = 20;
const CONCURRENT_WAIT_MS = 250;
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Recorded on the operation when a step fails; never shown to a client. */
type FailureCode =
  | "capacity_exceeded" | "definition_conflict" | "definition_failed" | "definition_missing" | "workspace_failed" | "activation_failed";

export function botAvatarSeed(botId: string): string {
  return createHash("sha256").update(`bot-avatar:${botId}`).digest("hex").slice(0, 32);
}

/** Hash of the normalized creation request; a retry with another payload is a conflict. */
export function instantiationPayloadHash(request: Pick<InstantiateBotRequest, "recipe" | "name" | "selection" | "configuration">): string {
  return createHash("sha256").update(JSON.stringify({
    recipe: { recipeId: request.recipe.recipeId, version: request.recipe.version },
    name: request.name ?? null,
    ...(request.configuration ? { configuration: request.configuration } : {}),
    ...(request.selection ? { selection: request.selection } : {}),
  })).digest("hex");
}

/**
 * The bot tables live in the chat repository's owner database, so its
 * connection (or open transaction) is also a bot executor once the bot
 * schema is migrated. Only the type changes; the runtime object is reused.
 */
export function ownerBotExecutor(kysely: Kysely<ChatDatabase>): Kysely<OwnerBotDatabase> {
  return kysely as unknown as Kysely<OwnerBotDatabase>;
}

function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === code;
}

/**
 * Creates the bot workspace, or reuses it on a retry of the same creation:
 * only a real, empty directory is reused, since no run has used it yet.
 */
export async function ensureBotWorkspace(homePath: string, botId: string): Promise<void> {
  try {
    await createBotWorkspace({ homePath, botId });
    return;
  } catch (error: unknown) {
    if (!isCode(error, "EEXIST")) throw error;
  }
  const path = botWorkspacePath(homePath, botId);
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new BotInstantiationError("unavailable");
  const directory = await opendir(path);
  let entry;
  try {
    entry = await directory.read();
  } finally {
    await directory.close();
  }
  if (entry) throw new BotInstantiationError("unavailable");
}

export type BotActivationInitializer = (db: Kysely<OwnerBotDatabase>, agent: ChatAgent) => Promise<void>;
/**
 * Runs in the transaction that reserves a creation, before the operation row is written. It locks whatever the
 * caller's cleanup also locks and throws to refuse, so no operation (and no agent file) outlives that record.
 */
export type BotReservationAdmission = (db: Kysely<OwnerBotDatabase>) => Promise<void>;

export function createBotInstantiation(deps: {
  db: BotExecutor;
  chats: Pick<ChatRepository, "withTransaction">;
  agents: Pick<ChatAgentStore, "createRecipeBot" | "get" | "count">;
  recipes: BotRecipeCatalog;
  personality?: OwnerPersonalityConfig;
  validateSelection?: (ownerId: string, selection: import("@matrix-os/contracts").CanonicalChatModelSelection) => Promise<void>;
  customRecipes?: Pick<ChatAgentRecipeResolver, "resolve">;
  ensureWorkspace(botId: string): Promise<void>;
  now?: () => Date;
}) {
  const now = () => (deps.now?.() ?? new Date()).toISOString();
  const operations = createBotOperationsRepository(deps.db);
  const owner = (ownerId: string) => ({ type: "personal" as const, ownerId });

  async function fail(operation: BotOperation, failureCode: FailureCode): Promise<void> {
    try {
      await operations.markFailed({
        ownerId: operation.ownerId, clientRequestId: operation.clientRequestId,
        baseRevision: operation.revision, failureCode, now: now(),
      });
    } catch (error: unknown) {
      console.warn("[bots] creation failure was not recorded:", error instanceof Error ? error.name : "UnknownError");
    }
  }

  /** Transaction 2: the caller's initialization, direct chat, binding and activation commit together. */
  async function activate(operation: BotOperation, agent: ChatAgent, initialize?: BotActivationInitializer): Promise<BotOperation> {
    return deps.chats.withTransaction(async (repository) => {
      const trx = ownerBotExecutor(repository.kysely);
      await initialize?.(trx, agent);
      const record = await repository.create(owner(operation.ownerId), {
        id: operation.chatId,
        // Derived from the reserved bot ID, so a person's own chat requests never collide with it.
        clientRequestId: `req_botchat_${operation.botId}`,
        title: agent.name,
        currentSelection: agent.selection,
      });
      if (record.chat.id !== operation.chatId) throw new BotInstantiationError("conflict");
      const at = now();
      await createBotBindingsRepository(trx).bindDirect({ ownerId: operation.ownerId, botId: operation.botId, chatId: operation.chatId, now: at }, trx);
      const active = await createBotOperationsRepository(trx).markActive({
        ownerId: operation.ownerId, clientRequestId: operation.clientRequestId, baseRevision: operation.revision, now: at,
      }, trx);
      // Delivered only if the chat, binding, and activation commit.
      await repository.appendOutboxEvent(owner(operation.ownerId), operation.chatId, record.chat.revision, "bot.created", {
        agentId: operation.botId, chatId: operation.chatId, revision: agent.revision,
      });
      return active;
    });
  }

  /**
   * Moves an unfinished operation forward with its fixed IDs. `definition`
   * creates or reads the bot's file; everything after it is idempotent. The
   * workspace is checked on every attempt, so an operation is never
   * activated with its workspace missing.
   */
  async function advance(operation: BotOperation, definition: () => Promise<ChatAgent | null>,
    initialize?: BotActivationInitializer): Promise<{ operation: BotOperation; agent: ChatAgent }> {
    let current = operation;
    let step: FailureCode = "definition_failed";
    try {
      const agent = await definition();
      if (!agent) {
        step = "definition_missing";
        throw new BotInstantiationError("unavailable");
      }
      step = "workspace_failed";
      await deps.ensureWorkspace(current.botId);
      if (current.status !== "file_created") {
        current = await operations.markFileCreated({
          ownerId: current.ownerId, clientRequestId: current.clientRequestId, baseRevision: current.revision, now: now(),
        });
      }
      step = "activation_failed";
      return { operation: await activate(current, agent, initialize), agent };
    } catch (error: unknown) {
      // Another request for the same creation moved it forward first; it is not a failure.
      if (error instanceof BotStateError && (error.code === "revision_conflict" || error.code === "invalid_transition")) {
        throw new ConcurrentCreationError();
      }
      const capacity = error instanceof ChatAgentStoreError && error.code === "agent_capacity";
      const conflict = error instanceof ChatAgentStoreError && error.code === "agent_conflict";
      if (!(error instanceof BotInstantiationError)) {
        console.warn("[bots] bot creation step failed:", step, error instanceof Error ? error.name : "UnknownError");
      }
      await fail(current, capacity ? "capacity_exceeded" : conflict ? "definition_conflict" : step);
      if (initialize && error instanceof BotInstantiationError && error.code === "conflict") throw error;
      throw new BotInstantiationError(capacity ? "rate_limited" : "unavailable");
    }
  }

  /** Answers a request whose operation is active; a concurrent duplicate may have finished it. */
  async function replay(operation: BotOperation, created: boolean): Promise<InstantiateBotResponse | undefined> {
    if (operation.status !== "active") return undefined;
    const agent = await deps.agents.get(owner(operation.ownerId), operation.botId);
    if (!agent) throw new BotInstantiationError("unavailable");
    return response(operation, agent, created);
  }

  /** Waits, bounded, for a concurrent request to finish the same creation. */
  async function awaitConcurrent(ownerId: string, clientRequestId: string, created: boolean): Promise<InstantiateBotResponse> {
    for (let attempt = 0; attempt < CONCURRENT_WAIT_ATTEMPTS; attempt += 1) {
      const latest = await operations.get(ownerId, clientRequestId);
      const replayed = latest ? await replay(latest, created) : undefined;
      if (replayed) return replayed;
      if (!latest || latest.status === "failed_recoverable") break;
      await sleep(CONCURRENT_WAIT_MS);
    }
    throw new BotInstantiationError("unavailable");
  }

  function response(operation: BotOperation, agent: ChatAgent, created: boolean): InstantiateBotResponse {
    return InstantiateBotResponseSchema.parse({
      agent: { id: agent.id, name: agent.name, avatarSeed: botAvatarSeed(agent.id), revision: agent.revision, status: "active" },
      chatId: operation.chatId,
      operation: created ? "created" : "replayed",
    });
  }

  async function instantiate(ownerId: string, requestValue: unknown, custom?: import("@matrix-os/contracts").CreateManagedCustomBotRequest,
    initialize?: BotActivationInitializer, admit?: BotReservationAdmission): Promise<InstantiateBotResponse> {
      const parsed = InstantiateBotRequestSchema.safeParse(requestValue);
      if (!parsed.success) throw new BotInstantiationError("invalid_request");
      const request = parsed.data;
    if (request.recipe.recipeId === ROUTINE_DIRECT_CHAT_RECIPE_REF.recipeId) throw new BotInstantiationError("invalid_request");
      if (!custom && isManagedCustomOperationRequestId(request.clientRequestId)) throw new BotInstantiationError("invalid_request");
      const payloadHash = custom ? createHash("sha256").update(JSON.stringify(["managed-custom-v1", custom])).digest("hex") : instantiationPayloadHash(request);
      const scope = owner(ownerId);
      // A retry is answered from its operation first, so retiring a recipe never breaks replay.
      const existing = await operations.get(ownerId, request.clientRequestId);
      if (existing && existing.payloadHash !== payloadHash) throw new BotInstantiationError("conflict");
      const replayedExisting = existing ? await replay(existing, false) : undefined;
      if (replayedExisting) return replayedExisting;
      let recipe;
      try {
        if (!custom && request.recipe.recipeId === MANAGED_CUSTOM_BOT_RECIPE_REF.recipeId) throw new BotInstantiationError("invalid_request");
        if (custom) {
          recipe = { ...MANAGED_CUSTOM_BOT_RECIPE_REF, name: custom.name, description: custom.description, instructions: custom.instructions };
        } else {
          recipe = deps.recipes.resolve(request.recipe);
          await configuredCatalogProcedure(recipe, { ...recipe, ...request.configuration, name: request.name ?? recipe.name },
            deps.customRecipes, { ownerId, personality: deps.personality });
        }
      } catch (error: unknown) {
        if (error instanceof ManagedCustomDefinitionError) throw new BotInstantiationError("invalid_request", error.code);
        if (!(error instanceof BotRecipeCatalogError)) throw error;
        if (!existing) throw new BotInstantiationError("invalid_request");
        // An unfinished creation of a now-retired recipe finishes only from its saved definition.
        recipe = undefined;
      }
      if (request.selection) {
        if (!deps.validateSelection) throw new BotInstantiationError("invalid_request");
        await deps.validateSelection(ownerId, request.selection);
      }
      if (custom) {
        try {
          await resolveManagedCustomDefinition(custom, deps.customRecipes);
        } catch (error) {
          if (error instanceof ManagedCustomDefinitionError) throw new BotInstantiationError("invalid_request", error.code);
          throw error;
        }
      }
      // Checked before reserving so a full owner is refused without leaving an operation behind.
      if (!existing && await deps.agents.count(scope) >= 100) throw new BotInstantiationError("rate_limited");
      let reserved: { operation: BotOperation; created: boolean };
      try {
        const reservation = { ownerId, clientRequestId: request.clientRequestId, payloadHash, now: now() };
        // Admission and the operation row commit together: the caller's cleanup either sees the operation or
        // has already removed what admission checks for.
        reserved = admit
          ? await deps.db.transaction().execute(async (trx) => { await admit(trx); return operations.reserve(reservation, trx); })
          : await operations.reserve(reservation);
      } catch (error: unknown) {
        if (error instanceof BotStateError && error.code === "conflict") throw new BotInstantiationError("conflict");
        throw error;
      }
      const { operation, created } = reserved;
      const replayed = await replay(operation, false);
      if (replayed) return replayed;
      const definition = recipe
        ? () => deps.agents.createRecipeBot(scope, {
          id: operation.botId,
          createHash: payloadHash,
          fields: {
            name: request.name ?? recipe.name,
            description: request.configuration?.description ?? recipe.description,
            instructions: request.configuration?.instructions ?? recipe.instructions,
            selection: request.selection ?? MATRIX_BOT_SELECTION,
          },
          recipeRef: { recipeId: recipe.recipeId, version: recipe.version },
          recipe: custom?.recipe ?? request.configuration?.recipe,
        })
        : () => deps.agents.get(scope, operation.botId);
      try {
        const finished = await advance(operation, definition, initialize);
        return response(finished.operation, finished.agent, created);
      } catch (error: unknown) {
        if (error instanceof ConcurrentCreationError) return awaitConcurrent(ownerId, request.clientRequestId, created);
        if (!(error instanceof BotInstantiationError) || error.code !== "unavailable") throw error;
        const latest = await operations.get(ownerId, request.clientRequestId);
        const concurrent = latest ? await replay(latest, created) : undefined;
        if (concurrent) return concurrent;
        throw error;
      }
    }
  function parseCustom(requestValue: unknown) {
    const parsed = CreateManagedCustomBotRequestSchema.safeParse(requestValue);
    if (!parsed.success) {
      const fields = CreateChatAgentRequestSchema.safeParse(requestValue);
      throw new BotInstantiationError("invalid_request", fields.success && fields.data.recipe?.skills.includes("matrix-jev-email-triage") ? "unsupported_skill" : undefined);
    }
    return parsed.data;
  }

  function customRequest(clientRequestId: string, input: ReturnType<typeof parseCustom>) {
    return { clientRequestId, recipe: MANAGED_CUSTOM_BOT_RECIPE_REF, name: input.name, selection: input.selection };
  }

  return {
    instantiate: (ownerId: string, requestValue: unknown) => instantiate(ownerId, requestValue),
    /** The creation request with this ID: the bot it reserved, its payload, and whether it finished. */
    async attempt(ownerId: string, clientRequestId: string): Promise<{ active: boolean; botId: string; payloadHash: string } | null> {
      const operation = await operations.get(ownerId, clientRequestId);
      return operation ? { active: operation.status === "active", botId: operation.botId, payloadHash: operation.payloadHash } : null;
    },
    /**
     * Finishes an unfinished creation from its saved definition, as reconciliation does, waiting for
     * a request already finishing it. False only when it never wrote one: then only a new request
     * can create the bot.
     */
    async finishFromDefinition(ownerId: string, clientRequestId: string): Promise<boolean> {
      // A custom bot's creation and recovery carry their own owner and revision checks.
      if (isManagedCustomOperationRequestId(clientRequestId)) throw new BotInstantiationError("invalid_request");
      const operation = await operations.get(ownerId, clientRequestId);
      if (!operation) return false;
      if (operation.status === "active") return true;
      const saved = () => deps.agents.get(owner(ownerId), operation.botId);
      if (!await saved()) return false;
      try {
        await advance(operation, saved);
      } catch (error: unknown) {
        if (!(error instanceof ConcurrentCreationError)) throw error;
        // Another request is finishing it; it is never reported as unfinished meanwhile.
        await awaitConcurrent(ownerId, clientRequestId, false);
      }
      return true;
    },
    async createCustom(ownerId: string, requestValue: unknown): Promise<InstantiateBotResponse> {
      const input = parseCustom(requestValue);
      return instantiate(ownerId, customRequest(managedCustomOperationRequestId(ownerId, input.clientRequestId), input), input);
    },
    /** Internal entry point. User-supplied creation requests cannot reach the Hatch operation namespace. */
    async createHatched(ownerId: string, draftId: string, requestValue: unknown, initialize: BotActivationInitializer,
      options: { resumeLegacy?: boolean; admitReservation?: BotReservationAdmission } = {}): Promise<InstantiateBotResponse> {
      const input = parseCustom(requestValue);
      const initializeExact: BotActivationInitializer = async (trx, agent) => {
        if (!isDeepStrictEqual(agent.selection, input.selection) || !isDeepStrictEqual(agent.recipe, input.recipe)) throw new BotInstantiationError("conflict");
        await initialize(trx, agent);
      };
      // Old drafts used ordinary managed-custom IDs. Replay that exact payload where it exists rather than create a duplicate.
      const legacy = options.resumeLegacy ? await operations.get(ownerId, managedCustomOperationRequestId(ownerId, input.clientRequestId)) : undefined;
      const requestId = legacy?.clientRequestId ?? managedCustomHatchRequestId(ownerId, draftId, input.clientRequestId);
      const result = await instantiate(ownerId, customRequest(requestId, input), input, initializeExact, options.admitReservation);
      if (legacy && result.operation === "replayed") {
        // The old release may have activated the operation without publishing the draft.
        // The initializer verifies the claim and file and is also safe if another retry already completed it.
        await deps.chats.withTransaction(async (repository) => {
          const agent = await deps.agents.get(owner(ownerId), result.agent.id);
          if (!agent) throw new BotInstantiationError("conflict");
          await initializeExact(ownerBotExecutor(repository.kysely), agent);
        });
      }
      return result;
    },
    /**
     * Reconciliation: finishes an unfinished operation whose definition file
     * exists. Without one, the payload is unknown, so the operation is marked
     * recoverable and only a retried request can finish it.
     */
    async resume(operation: BotOperation): Promise<void> {
      // Existing-identity recovery needs its explicit owner/revision checks.
      // Ordinary reconciliation must never adopt an unpromoted legacy file.
      if (isManagedCustomRecoveryRequestId(operation.clientRequestId)) return;
      try {
        await advance(operation, () => deps.agents.get(owner(operation.ownerId), operation.botId));
      } catch (error: unknown) {
        // A request finishing the same creation is not a reconciliation failure.
        if (!(error instanceof ConcurrentCreationError)) throw error;
      }
    },
  };
}

export type BotInstantiation = ReturnType<typeof createBotInstantiation>;
