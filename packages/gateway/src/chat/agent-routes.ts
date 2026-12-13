import { sql } from "kysely";
import { publicChatIdPredicate } from "./routine-direct-visibility.js";
import { matrixOpenAiSelectionBinding } from "@matrix-os/contracts";
import { isChatAgentDriver, isManagedCustomBot, jevHermesRoute, matrixAnthropicSelectionBinding, sameMatrixAnthropicSelectionBinding, MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID, MATRIX_PI_ANTHROPIC_API_INSTANCE_ID, MATRIX_ANTHROPIC_API_INSTANCE_ID } from "@matrix-os/contracts";
import {
  acceptsBotSlackReviewPolicy, ChatAgentIdSchema, ChatAgentSchema, ChatAgentListResponseSchema, ChatMentionSearchResponseSchema,
  ChatAgentRecipeCatalogSchema,
  ChatContextSnapshotSchema, CreateChatAgentRequestSchema, UpdateChatAgentRequestSchema,
  CanonicalChatIdSchema, CanonicalChatResourceReferenceSchema, type CanonicalChatModelSelection, type ChatAgent,
} from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { isDeepStrictEqual } from "node:util";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { ChatAgentStoreError, type ChatAgentStore } from "./agent-store.js";
import { ChatAgentContextError, type ChatAgentContext } from "./agent-context.js";
import type { ChatAgentRecipeResolver } from "./agent-recipe.js";
import { bindJevInboxRecipe, isJevInboxRecipe, JevRecipeBindingError, type GmailAccountRow } from "./jev-recipe-authority.js";
import { revokeHermesJevCapabilitiesForAgent } from "./hermes-integration-capability.js";
import type { ChatRepository } from "./repository.js";
import { validateChatProviderSelection, type ChatProviderCatalogService } from "./provider-catalog.js";
import type { ManagedCustomRecovery } from "../bots/managed-custom-recovery.js";
import { configuredCatalogProcedure, ManagedCustomDefinitionError, resolveManagedCustomDefinition } from "../bots/custom-definition.js";
import type { BotRecipeCatalog } from "../bots/recipe-catalog.js";
import type { OwnerPersonalityConfig } from "../bots/owner-personality.js";
import type { EmployeeMailboxes } from "../rabbits/mailboxes.js";

const ListSchema = z.object({ includeManagedCustomRecoveries: z.literal("true").optional() }).strict();

const SearchSchema = z.object({
  query: z.string().trim().max(200).default(""),
  chatId: CanonicalChatIdSchema.optional(),
}).strict();

function selectionIdentity(selection: CanonicalChatModelSelection) {
  return { instanceId: selection.instanceId, model: selection.model,
    options: [...(selection.options ?? [])].sort((a, b) => a.id.localeCompare(b.id)) };
}

function projectAgent(agent: ChatAgent, includeSlackReviewPolicy: boolean) {
  if (includeSlackReviewPolicy || agent.slackReviewPolicy === undefined) return agent;
  const { slackReviewPolicy: _policy, ...legacy } = agent;
  return legacy;
}

export function createChatAgentRoutes(options: {
  agents?: ChatAgentStore;
  recovery?: Pick<ManagedCustomRecovery, "projectUnfinished">;
  repository?: ChatRepository;
  context?: ChatAgentContext;
  recipes?: ChatAgentRecipeResolver;
  botRecipes?: BotRecipeCatalog;
  personality?: OwnerPersonalityConfig;
  mailboxes?: Pick<EmployeeMailboxes, "current">;
  enabled(): boolean;
  catalog: Pick<ChatProviderCatalogService, "getCatalog">;
  getPrincipal(context: Context): RequestPrincipal;
  listGmailAccounts?: (ownerId: string) => Promise<readonly GmailAccountRow[]>;
}): Hono {
  const routes = new Hono();
  const limit = bodyLimit({ maxSize: 40 * 1024, onError: (c) => c.json({ error: "Request too large" }, 413) });
  const owner = (context: Context) => ({ type: "personal" as const, ownerId: options.getPrincipal(context).userId });
  routes.onError((error: unknown, context) => {
    if (isRequestPrincipalError(error)) {
      const mapped = mapRequestPrincipalError(error);
      if (mapped.log) console.warn("[chat-agents] Principal context unavailable:", error.name);
      return context.json(mapped.body, mapped.status);
    }
    if (error instanceof Error && error.name === "BodyLimitError") return context.json({ error: "Request too large" }, 413);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return context.json({ error: "Invalid request" }, 400);
    if (error instanceof ManagedCustomDefinitionError) return context.json({ error: error.code === "unsupported_skill"
      ? "Choose a supported Bot skill." : "Shorten the Bot instructions or remove some skills." }, 400);
    if (error instanceof ChatAgentStoreError && error.code === "agent_not_found"
      || error instanceof ChatAgentContextError && error.code === "context_unavailable") {
      return context.json({ error: "Agent or Chat not found" }, 404);
    }
    if (error instanceof ChatAgentStoreError && error.code === "agent_conflict") {
      return context.json({ error: "Agent changed. Refresh and try again." }, 409);
    }
    if (error instanceof JevRecipeBindingError) {
      return context.json({ error: error.code === "account_unavailable"
        ? "Selected Gmail account is unavailable. Refresh and try again."
        : "Agents are temporarily unavailable." }, error.code === "account_unavailable" ? 409 : 503);
    }
    console.warn("[chat-agents] Request failed:", error instanceof Error ? error.name : "UnknownError");
    return context.json({ error: "Agents are temporarily unavailable." }, 503);
  });
  function requireServices() {
    if (!options.agents || !options.repository || !options.context) throw new Error("Chat Agent services unavailable");
    return { agents: options.agents, repository: options.repository, context: options.context };
  }
  function requireRecipes() {
    if (!options.recipes) throw new Error("Chat Agent recipe services unavailable");
    return options.recipes;
  }
  async function validSelection(principal: RequestPrincipal, selection: CanonicalChatModelSelection, jev = false): Promise<boolean> {
    const catalog = await options.catalog.getCatalog(principal);
    if (selection.instanceId === "matrix_openai_api") {
      const instance = catalog.instances.find(candidate => candidate.id === selection.instanceId);
      const source = matrixOpenAiSelectionBinding(selection.options), current = matrixOpenAiSelectionBinding(instance?.defaultSelection?.options);
      if (!source || !current || instance?.driverKind !== "matrix_bot" || source.credentialGeneration !== current.credentialGeneration
        || source.connectionRevision !== current.connectionRevision) return false;
    }
    if (selection.instanceId === MATRIX_ANTHROPIC_API_INSTANCE_ID) {
      const instance = catalog.instances.find(candidate => candidate.id === selection.instanceId);
      if (!matrixAnthropicSelectionBinding(selection.options) || instance?.driverKind !== "matrix_bot"
        || !sameMatrixAnthropicSelectionBinding(selection.options, instance.defaultSelection?.options)) return false;
    }
    const checked = validateChatProviderSelection({ catalog, selection,
      requirements: { interactionMode: "default", permissionMode: ["matrix_chatgpt_plan", MATRIX_ANTHROPIC_API_INSTANCE_ID, "matrix_openai_api"].includes(selection.instanceId) ? "default" : "full_access" },
    });
    return checked.ok && (["matrix_chatgpt_plan", MATRIX_ANTHROPIC_API_INSTANCE_ID, "matrix_openai_api"].includes(selection.instanceId) || isChatAgentDriver(checked.instance.driverKind))
      && (!jev || (jevHermesRoute(selection) !== null && checked.instance.driverKind === "hermes"
        && checked.instance.defaultSelection?.model === selection.model));
  }
  routes.get("/api/chat-agents", async (c) => {
    const scope = owner(c);
    const query = ListSchema.parse(c.req.query());
    if (!options.enabled()) return c.json({ enabled: false, agents: [] });
    const { agents } = requireServices();
    const listed = await agents.list(scope);
    const projection = query.includeManagedCustomRecoveries && options.recovery ? { managedCustomRecoveries: await options.recovery.projectUnfinished(scope.ownerId, listed) } : {};
    c.header("Vary", "Accept", { append: true });
    const includeSlackReviewPolicy = acceptsBotSlackReviewPolicy(c.req.header("Accept"));
    return c.json(ChatAgentListResponseSchema.parse({ enabled: true, agents: listed.map(agent => projectAgent(agent, includeSlackReviewPolicy)), ...projection }));
  });
  routes.get("/api/chat-agents/recipe-catalog", async (c) => {
    owner(c);
    if (!options.enabled()) {
      return c.json(ChatAgentRecipeCatalogSchema.parse({ enabled: false, skills: [], services: [] }));
    }
    return c.json(ChatAgentRecipeCatalogSchema.parse(await requireRecipes().catalog()));
  });
  routes.post("/api/chat-agents", limit, async (c) => {
    const principal = options.getPrincipal(c);
    if (!options.enabled()) return c.json({ error: "Agents are disabled." }, 409);
    const { agents } = requireServices();
    const input = CreateChatAgentRequestSchema.parse(await c.req.json());
    const scope = { type: "personal" as const, ownerId: principal.userId };
    const existing = await agents.findCreated(scope, input);
    if (existing) return c.json(ChatAgentSchema.parse(projectAgent(existing, false)), 201);
    if ([MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID, MATRIX_PI_ANTHROPIC_API_INSTANCE_ID, "matrix_pi_openai_api"].includes(input.selection.instanceId)) return c.json({ error: "Choose an available Agent model." }, 400);
    if (["matrix_chatgpt_plan", MATRIX_ANTHROPIC_API_INSTANCE_ID, "matrix_openai_api"].includes(input.selection.instanceId)) return c.json({ error: "Choose a Matrix Bot for this connection." }, 400);
    if (!await validSelection(principal, input.selection, isJevInboxRecipe(input.recipe))) return c.json({ error: "Choose an available Agent model." }, 400);
    let recipe;
    try {
      recipe = input.recipe ? await bindJevInboxRecipe({ ownerId: principal.userId, recipe: input.recipe,
        listGmailAccounts: options.listGmailAccounts }) : undefined;
    } catch (error: unknown) {
      // A concurrent identical create can commit while inventory is failing.
      const saved = await agents.findCreated(scope, input);
      if (saved) return c.json(ChatAgentSchema.parse(projectAgent(saved, false)), 201);
      throw error;
    }
    return c.json(ChatAgentSchema.parse(projectAgent(await agents.create(scope, input, recipe), false)), 201);
  });
  routes.patch("/api/chat-agents/:agentId", limit, async (c) => {
    const principal = options.getPrincipal(c);
    const id = ChatAgentIdSchema.parse(c.req.param("agentId"));
    if (!options.enabled()) return c.json({ error: "Agents are disabled." }, 409);
    const { agents } = requireServices();
    const input = UpdateChatAgentRequestSchema.parse(await c.req.json());
    const current = await agents.get({ type: "personal", ownerId: principal.userId }, id);
    if (!current) return c.json({ error: "Agent or Chat not found" }, 404);
    const managed = isManagedCustomBot(current);
    const selectionChanged = input.selection !== undefined && (!managed
      || !isDeepStrictEqual(selectionIdentity(input.selection), selectionIdentity(current.selection)));
    const recipeChanged = input.recipe !== undefined && (!managed
      || !isDeepStrictEqual(input.recipe ?? undefined, current.recipe));
    const nameChanged = input.name !== undefined && input.name !== current.name;
    const instructionsChanged = input.instructions !== undefined && input.instructions !== current.instructions;
    const definition = { ...current, ...input, recipe: input.recipe === null ? undefined : input.recipe ?? current.recipe };
    const promptMailbox = () => options.mailboxes?.current(principal.userId, id).catch((error: unknown) => {
      console.warn("[chat-agents] Delegated mailbox unavailable:", error instanceof Error ? error.name : "UnknownError");
      return null;
    });
    // Editors resubmit unchanged executable fields. Description/withdrawal
    // recovery must not depend on rereading skills or rebinding the same source.
    if (managed && input.recipe?.skills.includes("matrix-jev-email-triage")) throw new ManagedCustomDefinitionError("unsupported_skill");
    if (managed && (nameChanged || instructionsChanged || recipeChanged || selectionChanged || input.archived === false)) {
      await resolveManagedCustomDefinition(definition, options.recipes, await promptMailbox());
    }
    const namedRecipeChanged = recipeChanged && !isDeepStrictEqual(definition.recipe, current.recipe);
    if (!managed && current.recipeRef && (namedRecipeChanged || instructionsChanged || nameChanged && options.botRecipes)) {
      if (!options.botRecipes) throw new Error("Bot recipe catalog unavailable");
      await configuredCatalogProcedure(options.botRecipes.resolve(current.recipeRef), definition, options.recipes,
        { ownerId: principal.userId, personality: options.personality, mailbox: await promptMailbox() });
    }
    if (input.selection && [MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID, MATRIX_PI_ANTHROPIC_API_INSTANCE_ID, "matrix_pi_openai_api"].includes(input.selection.instanceId)) return c.json({ error: "Choose an available Agent model." }, 400);
    if (input.selection && ["matrix_chatgpt_plan", MATRIX_ANTHROPIC_API_INSTANCE_ID, "matrix_openai_api"].includes(input.selection.instanceId) && !current.recipeRef) return c.json({ error: "Choose a Matrix Bot for this connection." }, 400);
    const automatic = input.selection?.instanceId === "matrix_bot_default" && input.selection.model === "auto"
      && !Object.keys(input.selection.options ?? {}).length;
    if (input.selection && current.recipeRef && !automatic && ! ["matrix_pi_default", "matrix_chatgpt_plan", MATRIX_ANTHROPIC_API_INSTANCE_ID, "matrix_openai_api"].includes(input.selection.instanceId)) {
      return c.json({ error: "Choose an available Matrix AI model." }, 400);
    }
    const jev = isJevInboxRecipe(input.recipe === null ? undefined : input.recipe ?? current.recipe);
    if ((selectionChanged || (recipeChanged && input.recipe && jev) || (jev && input.archived === false))
      && !(current.recipeRef && automatic) && !await validSelection(principal, input.selection ?? current.selection, jev)) return c.json({ error: "Choose an available Agent model." }, 400);
    const recipe = input.recipe && recipeChanged ? await bindJevInboxRecipe({ ownerId: principal.userId, recipe: input.recipe,
      listGmailAccounts: options.listGmailAccounts }) : undefined;
    const updated = await agents.update({ type: "personal", ownerId: principal.userId }, id, input, recipe);
    revokeHermesJevCapabilitiesForAgent(principal.userId, id);
    c.header("Vary", "Accept", { append: true });
    return c.json(ChatAgentSchema.parse(projectAgent(updated, acceptsBotSlackReviewPolicy(c.req.header("Accept")))));
  });
  routes.get("/api/chat-mentions", async (c) => {
    const scope = owner(c);
    const input = SearchSchema.parse(c.req.query());
    if (!options.enabled()) return c.json({ enabled: false, resources: [] });
    const { agents, repository } = requireServices();
    const roles = (await agents.list(scope)).filter((agent) =>
      `${agent.name} ${agent.description}`.toLowerCase().includes(input.query.toLowerCase())).slice(0, 20);
    let query = repository.kysely.selectFrom("chats").select(["id", "title"])
      .where("owner_type", "=", scope.type).where("owner_id", "=", scope.ownerId)
      .where("lifecycle", "=", "active").where("collaboration", "is", null)
      .where(publicChatIdPredicate(sql.ref("chats.id")));
    if (input.chatId) query = query.where("id", "!=", input.chatId);
    if (input.query) query = query.where("title", "ilike", `%${input.query.replace(/[\\%_]/g, "\\$&")}%`);
    const chats = await query.orderBy("updated_at", "desc").orderBy("id").limit(20).execute();
    return c.json(ChatMentionSearchResponseSchema.parse({ enabled: true, resources: [
      ...roles.map((agent) => ({ kind: "agent", id: agent.id, label: agent.name, revision: String(agent.revision) })),
      ...chats.map((chat) => {
        const label = CanonicalChatResourceReferenceSchema.shape.label.safeParse(chat.title);
        return { kind: "chat", id: chat.id, label: label.success ? label.data : "Chat" };
      }),
    ] }));
  });
  routes.get("/api/chat-context/:chatId", async (c) => {
    const scope = owner(c);
    const chatId = CanonicalChatIdSchema.parse(c.req.param("chatId"));
    if (!options.enabled()) return c.json({ error: "Chat references are disabled." }, 409);
    return c.json(ChatContextSnapshotSchema.parse(await requireServices().context.preview(scope, chatId)));
  });
  return routes;
}
