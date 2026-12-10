import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createCanonicalChatRoutes, type CanonicalChatRouteService } from "../../packages/gateway/src/chat/routes.js";
import { enqueueCanonicalQueuedTurn } from "../../packages/gateway/src/chat/queue-admission.js";
import { admitCanonicalTurn } from "../../packages/gateway/src/chat/turn-admission.js";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { ChatAgentStore } from "../../packages/gateway/src/chat/agent-store.js";
import { ChatAgentContext, contextPrompt } from "../../packages/gateway/src/chat/agent-context.js";
import { createChatAgentRecipeResolver } from "../../packages/gateway/src/chat/agent-recipe.js";
import { jsonb } from "../../packages/gateway/src/chat/records.js";

const owner = { type: "personal" as const, ownerId: "owner_context" };
const request = {
  clientRequestId: "req_context", baseRevision: 0,
  selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
  interactionMode: "default", permissionMode: "full_access",
  parts: [{ type: "text" as const, text: "Prepare the next steps" }],
};
const mention = (kind: "agent" | "chat", id: string) => ({
  type: "resource_reference" as const, resource: { kind, id, label: "Forged label" },
});

describe("server-resolved Chat mention context", () => {
  let home: string;
  let repository: ChatRepository;
  let agents: ChatAgentStore;
  let context: ChatAgentContext;
  let enabled = true;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "matrix-chat-context-"));
    repository = new ChatRepository((await createTestPGlite()).dialect);
    await repository.bootstrap();
    agents = new ChatAgentStore({ homePath: home, db: repository.kysely });
    await agents.bootstrap();
    enabled = true;
    const skillsRoot = join(home, "skills/matrix");
    for (const [directory, id, description, body] of [
      ["personal-daily-brief", "matrix-personal-daily-brief", "Prepare a personal daily brief.", "Read inbox and calendar without writing."],
      ["integrations", "matrix-integrations", "Use Matrix integrations safely.", "Use the real Matrix integration tools."],
      ["jev-email-triage", "matrix-jev-email-triage", "Review Gmail with Jev.", "Review one selected thread without writing."],
    ]) {
      await mkdir(join(skillsRoot, directory), { recursive: true });
      await writeFile(join(skillsRoot, directory, "SKILL.md"),
        `---\nname: ${id}\ndescription: ${description}\nauthor: Matrix OS\n---\n${body}\n`);
    }
    context = new ChatAgentContext({
      repository,
      agents,
      enabled: () => enabled,
      recipes: createChatAgentRecipeResolver({
        skillsRoot,
        services: [{ id: "gmail", name: "Gmail" }, { id: "google_calendar", name: "Google Calendar" }],
      }),
    });
    for (const id of ["chat_current", "chat_source"]) {
      await repository.create(owner, { id, clientRequestId: `req_${id}`, title: id === "chat_source" ? "Launch decisions" : "Current Chat" });
    }
    await repository.kysely.insertInto("chat_messages").values({
      id: "msg_source", chat_id: "chat_source", seq: 1, role: "user", state: "committed",
      // An owner message in a private Chat; team discussion rows never reach model context (spec 121).
      turn_id: null, run_id: null, actor_id: null, purpose: "ai_request",
      parts: jsonb([{ type: "text", text: "The partner review is on Thursday." },
        mention("chat", "chat_private")]), byte_count: 100,
      search_text: "The partner review is on Thursday.", created_at: new Date(),
    }).execute();
  });
  afterEach(async () => {
    await agents.close();
    await repository.kysely.destroy();
    await rm(home, { recursive: true, force: true });
  });

  it("resolves authorized transcript text and titles without expanding references recursively", async () => {
    const prepared = await context.prepare(owner, "chat_current", {
      ...request, parts: [...request.parts, mention("chat", "chat_source")],
    });
    expect(prepared.context?.chats).toEqual([{
      chatId: "chat_source", title: "Launch decisions", throughSeq: 1,
      text: "User: The partner review is on Thursday.", truncated: false,
    }]);
    const prompt = contextPrompt("Prepare the next steps", prepared.context);
    expect(prompt).toContain("The partner review is on Thursday.");
    expect(prompt).not.toContain("chat_private");
    expect(prompt).not.toContain("Forged label");
  });

  it("pins an Agent definition and execution route without mutating the request's default route", async () => {
    const agent = await agents.create(owner, {
      clientRequestId: "req_bot", name: "Meeting helper", description: "Prepare meeting briefs",
      instructions: "List decisions and owners.",
      selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
    });
    const input = { ...request, parts: [...request.parts, mention("agent", agent.id)] };
    const prepared = await context.prepare(owner, "chat_current", input);
    expect(prepared.selection).toEqual(agent.selection);
    expect(input.selection.instanceId).toBe("codex_default");
    expect(prepared.context?.agent).toMatchObject({ id: agent.id, name: "Meeting helper", revision: 1 });
    await agents.update(owner, agent.id, { baseRevision: 1, instructions: "New instructions" });
    expect(prepared.context?.agent?.instructions).toBe("List decisions and owners.");
    await context.revalidate(owner, "chat_current", prepared.context);
    await agents.update(owner, agent.id, { baseRevision: 2, archived: true });
    await expect(context.revalidate(owner, "chat_current", prepared.context)).rejects.toMatchObject({ code: "context_unavailable" });
  });

  it("reads a legacy Jev bot but refuses an unbound run before any tool can execute", async () => {
    const legacy = await agents.create(owner, {
      clientRequestId: "req_legacy_jev", name: "Legacy Jev", description: "Old recipe",
      instructions: "The mailbox is me@example.test; follow the skill.",
      selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
      recipe: { skills: ["matrix-jev-email-triage", "matrix-integrations"],
        integrations: [{ service: "gmail", accountLabel: "My Gmail" }], output: "Proposals" },
    });
    expect((await agents.get(owner, legacy.id))?.id).toBe(legacy.id);
    await expect(context.prepare(owner, "chat_current", {
      ...request, parts: [...request.parts, mention("agent", legacy.id)],
    })).rejects.toMatchObject({ code: "context_unavailable" });
  });

  it("preserves Supervised mode for a saved Codex Agent", async () => {
    const agent = await agents.create(owner, {
      clientRequestId: "req_supervised_bot", name: "Supervised helper", description: "Reviews work",
      instructions: "Review before editing.",
      selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
    });
    const prepared = await context.prepare(owner, "chat_current", {
      ...request, permissionMode: "supervised",
      parts: [...request.parts, mention("agent", agent.id)],
    });
    expect(prepared.permissionMode).toBe("supervised");
    expect(prepared.selection).toEqual(agent.selection);
    expect(prepared.context?.agent?.id).toBe(agent.id);
  });

  it("pins recipe instructions and renders explicit integration and output guidance", async () => {
    const agent = await agents.create(owner, {
      clientRequestId: "req_recipe_bot",
      name: "Daily brief",
      description: "Prepare the day",
      instructions: "Act as my daily briefing assistant.",
      selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
      recipe: {
        skills: ["matrix-personal-daily-brief", "matrix-integrations"],
        integrations: [{ service: "gmail" }, { service: "google_calendar", accountLabel: "Work" }],
        output: "English daily brief with source links",
      },
    });
    const prepared = await context.prepare(owner, "chat_current", {
      ...request,
      parts: [...request.parts, mention("agent", agent.id)],
    });
    expect(prepared.context?.agent?.recipe?.skills.map((skill) => skill.instructions)).toEqual([
      "Read inbox and calendar without writing.",
      "Use the real Matrix integration tools.",
    ]);
    const prompt = contextPrompt("Prepare the next steps", prepared.context);
    expect(prompt).toContain("Read inbox and calendar without writing.");
    expect(prompt).toContain("gmail (account not specified)");
    expect(prompt).toContain('google_calendar (account "Work")');
    expect(prompt).toContain("English daily brief with source links");
    expect(prompt).toContain("call list_integration_inventory");
    expect(prompt).toContain("describe_service for each selected service before call_service");
    expect(prompt).toContain("ask the user which account to use");
    expect(prompt).toContain("do not grant write permission");
    const deferred = contextPrompt("Prepare the next steps", prepared.context, { deferIntegrationGuidance: true });
    expect(deferred).not.toContain("call list_integration_inventory");
    expect(deferred).not.toContain("describe_service for each selected service");
    expect(deferred).toContain("gmail (account not specified)");
    expect(deferred).toContain("Read inbox and calendar without writing.");

    await writeFile(join(home, "skills/matrix/personal-daily-brief/SKILL.md"),
      "---\nname: matrix-personal-daily-brief\ndescription: Edited\nauthor: Matrix OS\n---\nEdited future instructions.\n");
    await context.revalidate(owner, "chat_current", prepared.context);
    expect(contextPrompt("Prepare the next steps", prepared.context)).not.toContain("Edited future instructions.");
  });

  it("rejects unavailable recipe dependencies before admission", async () => {
    const agent = await agents.create(owner, {
      clientRequestId: "req_missing_recipe_service",
      name: "Unavailable brief",
      description: "",
      instructions: "Prepare a brief.",
      selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
      recipe: { skills: [], integrations: [{ service: "not_installed" }], output: "Brief" },
    });
    await expect(context.prepare(owner, "chat_current", {
      ...request,
      parts: [...request.parts, mention("agent", agent.id)],
    })).rejects.toMatchObject({ code: "context_unavailable" });
  });

  it("admits Agents and references when an existing Chat has a 200-character title", async () => {
    const title = "A".repeat(200);
    await repository.kysely.updateTable("chats").set({ title }).execute();
    const agent = await agents.create(owner, {
      clientRequestId: "req_long_title", name: "Brief helper", description: "",
      instructions: "Summarize the day.", selection: { instanceId: "hermes_default", model: "gpt-5.6-sol" },
    });
    const prepared = await context.prepare(owner, "chat_current", {
      ...request, parts: [...request.parts, mention("agent", agent.id), mention("chat", "chat_source")],
    });
    expect(prepared.context?.history?.title).toBe(title);
    expect(prepared.context?.chats[0]?.title).toBe(title);
    expect((await context.preview(owner, "chat_source")).title).toBe(title);
  });

  it("fails closed for the disabled switch while ordinary Chat remains unchanged", async () => {
    enabled = false;
    await expect(context.prepare(owner, "chat_current", {
      ...request, parts: [...request.parts, mention("chat", "chat_source")],
    })).rejects.toMatchObject({ code: "feature_disabled" });
    const plain = await context.prepare(owner, "chat_current", request);
    expect(plain.context).toBeUndefined();
    expect(plain.selection).toEqual(request.selection);
    expect(contextPrompt("Ordinary prompt", plain.context)).toBe("Ordinary prompt");
  });

  it("rejects another owner, archived sources, self references and a revoked source at dispatch", async () => {
    await repository.create({ type: "personal", ownerId: "owner_other" }, {
      id: "chat_private", clientRequestId: "req_private", title: "Private",
    });
    for (const id of ["chat_private", "chat_current"]) {
      await expect(context.prepare(owner, "chat_current", { ...request, parts: [mention("chat", id)] }))
        .rejects.toMatchObject({ code: "context_unavailable" });
    }
    const prepared = await context.prepare(owner, "chat_current", { ...request, parts: [mention("chat", "chat_source")] });
    await repository.update(owner, "chat_source", { baseRevision: 0, lifecycle: "archived" });
    await expect(context.revalidate(owner, "chat_current", prepared.context)).rejects.toMatchObject({ code: "context_unavailable" });
    await expect(context.prepare(owner, "chat_current", { ...request, parts: [mention("chat", "chat_source")] }))
      .rejects.toMatchObject({ code: "context_unavailable" });
  });

  it("bounds source text, reports truncation, and never copies tool output", async () => {
    await repository.kysely.updateTable("chat_messages").set({
      parts: jsonb([{ type: "text", text: "x".repeat(20_000) }]),
    }).where("id", "=", "msg_source").execute();
    await repository.kysely.insertInto("chat_messages").values({
      id: "msg_tool", chat_id: "chat_source", seq: 2, role: "tool", state: "committed",
      turn_id: null, run_id: null, actor_id: null, purpose: "system",
      parts: jsonb([{ type: "text", text: "INTERNAL_TOOL_OUTPUT" }]), byte_count: 30,
      search_text: "", created_at: new Date(),
    }).execute();
    const prepared = await context.prepare(owner, "chat_current", { ...request, parts: [mention("chat", "chat_source")] });
    expect(prepared.context?.chats[0]?.text.length).toBeLessThanOrEqual(8_000);
    expect(prepared.context?.chats[0]?.truncated).toBe(true);
    expect(prepared.context?.chats[0]?.text).not.toContain("INTERNAL_TOOL_OUTPUT");
  });
  describe("recipe bot chats", () => {
    const botSelection = { instanceId: "matrix_bot_default", model: "auto" };
    function botContext(directBot: (chatId: string) => string | null) {
      return new ChatAgentContext({
        repository, agents, enabled: () => true,
        botChats: { directBot: async (_owner, chatId) => directBot(chatId) },
      });
    }

    it("runs a bot's own chat on the bot runtime by capability set, whatever was selected", async () => {
      await agents.createRecipeBot(owner, {
        id: "bot_0123456789abcdef01234567", createHash: "b".repeat(64),
        fields: { name: "Writing Bot", description: "", instructions: "Revise.", selection: botSelection },
        recipeRef: { recipeId: "writing-bot", version: "2026-09-27.1" },
      });
      const bots = botContext((chatId) => (chatId === "chat_current" ? "bot_0123456789abcdef01234567" : null));
      await expect(bots.prepare(owner, "chat_current", { ...request, permissionMode: "read_only" }))
        .resolves.toEqual({ selection: botSelection, interactionMode: "default", permissionMode: "default" });
      await expect(bots.prepare(owner, "chat_current", { ...request, parts: [...request.parts, mention("chat", "chat_source")] }))
        .rejects.toMatchObject({ code: "context_unavailable" });
    });

    // Fault: a reply in a recipe bot's chat reaches the bot without the quoted message.
    it("carries a reply's server-quoted excerpt into a recipe bot's run", async () => {
      const id = "bot_replycontext";
      await agents.createRecipeBot(owner, { id, createHash: "d".repeat(64),
        fields: { name: "Writing Bot", description: "", instructions: "Revise.", selection: botSelection },
        recipeRef: { recipeId: "writing-bot", version: "1" } });
      const bots = new ChatAgentContext({ repository, agents, enabled: () => true,
        botChats: { directBot: async (_owner, chatId) => chatId === "chat_current" ? id : null },
        replyResolver: async (_owner, _chatId, messageId) => messageId === "msg_quoted" ? { role: "assistant" as const, text: "Use exponential backoff" } : null });
      const prepared = await bots.prepare(owner, "chat_current", { ...request, replyTo: { messageId: "msg_quoted" } } as never);
      expect(prepared.context?.reply).toMatchObject({ role: "assistant" });
      expect(JSON.stringify(prepared.context?.reply)).toContain("Use exponential backoff");
      await expect(bots.prepare(owner, "chat_current", request)).resolves.toEqual({ selection: botSelection, interactionMode: "default", permissionMode: "default" });
    });

    it("preserves exact owner subscription options through the canonical direct Bot adapter", async () => {
      const plan = { instanceId: "matrix_chatgpt_plan", model: "account-model", options: [
        { id: "accountId", value: "account_own" }, { id: "grantRevision", value: "3" },
      ] };
      const id = "bot_0123456789abcdef01234567";
      await agents.createRecipeBot(owner, { id, createHash: "c".repeat(64),
        fields: { name: "Subscription Bot", description: "", instructions: "Revise.", selection: plan },
        recipeRef: { recipeId: "writing-bot", version: "2026-09-27.1" },
      });
      const bots = botContext(chatId => chatId === "chat_current" ? id : null);
      await expect(bots.prepare(owner, "chat_current", request)).resolves.toMatchObject({
        selection: { ...plan, instanceId: "matrix_bot_default" }, permissionMode: "default",
      });
      await expect(context.prepare(owner, "chat_source", { ...request, selection: plan }))
        .rejects.toMatchObject({ code: "context_unavailable" });
    });

    it.each(["openai-completions", "openai-responses"])("preserves the exact explicit OpenAI coordinator through recipe admission: %s", async api => {
      const id = "bot_openaicontext";
      await agents.createRecipeBot(owner, { id, createHash: "f".repeat(64),
        fields: { name: "Writing Bot", description: "", instructions: "Revise.", selection: botSelection },
        recipeRef: { recipeId: "writing-bot", version: "1" } });
      const selection = { instanceId: "matrix_openai_api", model: "gpt-4.1", options: [
        { id: "connectionRevision", value: "3" }, { id: "credentialGeneration", value: "e16625fe-cad7-4983-a9db-e808bbf104cc" }, { id: "api", value: api },
      ] };
      const bots = botContext(chat => chat === "chat_current" ? id : null);
      // The same preparation is rerun by queued-turn admission; neither pass may use saved Automatic.
      for (let pass = 0; pass < 2; pass += 1) expect((await bots.prepare(owner, "chat_current", { ...request, selection })).selection)
        .toEqual({ ...selection, instanceId: "matrix_bot_default" });
      await expect(context.prepare(owner, "chat_source", { ...request, selection })).rejects.toMatchObject({ code: "context_unavailable" });
      const stopAfterObservedSelection = new Error("synthetic catalog boundary");
      const getCatalog = vi.fn(async () => { throw stopAfterObservedSelection; });
      const record = await repository.get(owner, "chat_current");
      await expect(enqueueCanonicalQueuedTurn({ principal: { userId: owner.ownerId, source: "jwt" }, owner, chatId: "chat_current", input: { ...request, selection },
        repository: { get: async () => ({ ...record!, activeRun: { id: "run_active" } }) as never,
          findQueuedAdmission: async () => null, enqueueQueuedTurn: vi.fn() },
        agentContext: bots, catalog: { getCatalog }, adapters: { get: vi.fn() }, now: () => new Date(),
      })).rejects.toBe(stopAfterObservedSelection);
      expect(getCatalog).toHaveBeenCalledExactlyOnceWith({ userId: owner.ownerId, source: "jwt" }, { ...selection, instanceId: "matrix_bot_default" });
    });

    it.each([
      { instanceId: "matrix_openai_api", model: "gpt-4.1" },
      { instanceId: "matrix_openai_api", model: "gpt-4.1", options: [{ id: "connectionRevision", value: "3" }, { id: "credentialGeneration", value: "e16625fe-cad7-4983-a9db-e808bbf104cc" }] },
      { instanceId: "matrix_anthropic_api", model: "claude-model" },
      { instanceId: "matrix_anthropic_api", model: "claude-model", options: [{ id: "connectionRevision", value: "3" }] },
      { instanceId: "matrix_anthropic_api", model: "claude-model", options: [{ id: "credentialGeneration", value: "e16625fe-cad7-4983-a9db-e808bbf104cc" }] },
      { instanceId: "matrix_chatgpt_plan", model: "account-model" },
      { instanceId: "matrix_chatgpt_plan", model: "account-model", options: [{ id: "accountId", value: "account_own" }] },
    ])("rejects incomplete coordinator binding as a nonretryable Chat Turn selection error: %j", async selection => {
      const id = "bot_0123456789abcdef01234567";
      await agents.createRecipeBot(owner, { id, createHash: "d".repeat(64),
        fields: { name: "Writing Bot", description: "", instructions: "Revise.", selection: botSelection },
        recipeRef: { recipeId: "writing-bot", version: "2026-09-27.1" } });
      const bots = botContext(chatId => chatId === "chat_current" ? id : null);
      const getCatalog = vi.fn(async () => { throw new Error("Invalid source must fail before catalog or inference"); });
      const startDispatch = vi.fn(), persist = vi.spyOn(repository, "admitTurn");
      const service = { admitTurn: (principal, resolvedOwner, chatId, input) => admitCanonicalTurn({
        repository, agentContext: bots, catalog: { getCatalog }, adapters: new CanonicalChatProviderRegistry([]),
        assertOpen: () => {}, assertPersonalExecutionAllowed: async () => {}, reconcileActiveRuns: async () => {},
        reservePendingDispatch: () => {}, releasePendingDispatch: () => {}, atCapacity: () => false,
        hasStoppingExecution: () => false, startDispatch,
      }, principal, resolvedOwner, chatId, input) } as CanonicalChatRouteService;
      const app = new Hono().route("/", createCanonicalChatRoutes({ service, getPrincipal: () => ({ userId: owner.ownerId, source: "jwt" }) }));
      const response = await app.request("/api/chats/chat_current/turns", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...request, selection }) });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: { code: "model_unavailable", safeMessage: "The selected model is not available.", retryable: false, recoveryActions: ["select_provider"] } });
      expect(getCatalog).not.toHaveBeenCalled(); expect(startDispatch).not.toHaveBeenCalled(); expect(persist).not.toHaveBeenCalled();
    });

    it("preserves qualified Anthropic and funded coordinator choices while leaving unexpected errors untouched", async () => {
      const id = "bot_0123456789abcdef01234567";
      await agents.createRecipeBot(owner, { id, createHash: "e".repeat(64),
        fields: { name: "Writing Bot", description: "", instructions: "Revise.", selection: botSelection },
        recipeRef: { recipeId: "writing-bot", version: "2026-09-27.1" } });
      const bots = botContext(chatId => chatId === "chat_current" ? id : null);
      for (const selection of [
        { instanceId: "matrix_anthropic_api", model: "claude-model", options: [{ id: "connectionRevision", value: "3" }, { id: "credentialGeneration", value: "e16625fe-cad7-4983-a9db-e808bbf104cc" }] },
        { instanceId: "matrix_pi_default", model: "cloudflare:@cf/zai-org/glm-5.3-flash" },
      ]) {
        expect((await bots.prepare(owner, "chat_current", { ...request, selection })).selection)
          .toEqual({ ...selection, instanceId: "matrix_bot_default" });
      }
      const unexpected = new Error("Unrelated infrastructure failure");
      vi.spyOn(agents, "get").mockRejectedValueOnce(unexpected);
      await expect(bots.prepare(owner, "chat_current", request)).rejects.toBe(unexpected);
    });

    it("refuses a Bot-only subscription saved on a custom Agent rather than forwarding it to ordinary execution", async () => {
      const agent = await agents.create(owner, { clientRequestId: "req_custom_subscription", name: "Custom", description: "", instructions: "Revise.",
        selection: { instanceId: "matrix_chatgpt_plan", model: "account-model", options: [{ id: "accountId", value: "account_own" }, { id: "grantRevision", value: "3" }] } });
      const custom = botContext(chatId => chatId === "chat_current" ? agent.id : null);
      await expect(custom.prepare(owner, "chat_current", { ...request, permissionMode: "supervised" })).rejects.toMatchObject({ code: "context_unavailable" });
      await expect(context.prepare(owner, "chat_current", { ...request, parts: [...request.parts, mention("agent", agent.id)] })).rejects.toMatchObject({ code: "context_unavailable" });
    });

    it("refuses the bot runtime in any other chat, directly or through a mention", async () => {
      const bots = botContext(() => null);
      await expect(bots.prepare(owner, "chat_current", { ...request, selection: botSelection }))
        .rejects.toMatchObject({ code: "context_unavailable" });
      await expect(context.prepare(owner, "chat_current", { ...request, selection: botSelection }))
        .rejects.toMatchObject({ code: "context_unavailable" });
      const bot = await agents.createRecipeBot(owner, {
        id: "bot_0123456789abcdef01234567", createHash: "a".repeat(64),
        fields: { name: "Writing Bot", description: "", instructions: "Revise.", selection: botSelection },
        recipeRef: { recipeId: "writing-bot", version: "2026-09-27.1" },
      });
      await expect(bots.prepare(owner, "chat_current", { ...request, parts: [...request.parts, mention("agent", bot.id)] }))
        .rejects.toMatchObject({ code: "context_unavailable" });
    });
  });
});

it("defers integration availability to the run while retaining real pinned and custom skill text", async () => {
  const resolver = createChatAgentRecipeResolver({
    skillsRoot: join(process.cwd(), "skills/matrix"), services: [{ id: "gmail", name: "Gmail" }],
  });
  const recipe = await resolver.resolve({
    skills: ["matrix-integrations"], integrations: [{ service: "gmail" }], output: "Public summary",
  });
  const bundledBody = recipe.skills[0]!.instructions;
  expect(bundledBody).toContain("call `list_integration_inventory`");
  expect(bundledBody).toContain("`call_service`");
  const customBody = "Custom integration notes: retain this instruction exactly. Summarize the supplied public notes without using account tools.";
  const context = {
    version: 1 as const, requestHash: "a".repeat(64), chats: [],
    agent: { id: "bot_12345678", revision: 1, name: "Pinned recipe", instructions: "Preserve all source instructions.",
      recipe: { ...recipe, skills: [...recipe.skills, {
        id: "custom-integration-notes", name: "Matrix Integrations Custom", instructions: customBody, sha256: "b".repeat(64),
      }] } },
  };
  const annotation = "Follow the actual run tool guidance for built-in integrations and Custom MCP availability.";
  const scoped = contextPrompt("Find public documentation", context, { deferIntegrationGuidance: true });
  expect(scoped).toContain(annotation);
  expect(scoped).not.toContain("Ordinary Matrix integration steps in the pinned skills are unavailable");
  expect(scoped).toContain(bundledBody);
  expect(scoped).toContain(customBody);
  expect(scoped).not.toContain("Before making integration calls, call list_integration_inventory");
  const full = contextPrompt("Find public documentation", context);
  expect(full).not.toContain(annotation);
  expect(full).toContain(bundledBody);
  expect(full).toContain(customBody);
  expect(full).toContain("Before making integration calls, call list_integration_inventory");

});
