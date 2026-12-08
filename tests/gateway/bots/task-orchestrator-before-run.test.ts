import type { BotModelRoute } from "@matrix-os/contracts";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMatrixBotChatProviderAdapter } from "../../../packages/gateway/src/bots/chat-adapter.js";
import type { OwnerBotDatabase } from "../../../packages/gateway/src/bots/database.js";
import { createBotStateTransactions } from "../../../packages/gateway/src/bots/events.js";
import { createBotRecipeCatalog } from "../../../packages/gateway/src/bots/recipe-catalog.js";
import { createBotBindingsRepository } from "../../../packages/gateway/src/bots/repositories/bindings.js";
import { createBotTasksRepository } from "../../../packages/gateway/src/bots/repositories/tasks.js";
import { BotRuntimeRegistry } from "../../../packages/gateway/src/bots/runtime-registry.js";
import { MATRIX_BOT_SELECTION } from "../../../packages/gateway/src/bots/selection.js";
import { createBotTaskOrchestrator } from "../../../packages/gateway/src/bots/task-orchestrator.js";
import type { ChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { BOT, OWNER, createBotStateDatabase, insertChat } from "./bot-state-support.js";

const CHAT = "chat_botdirect1";
const RUNTIME = `runtime_${"f".repeat(32)}`;
const CREATED = "2026-09-27T12:00:00.000Z";
const ROUTE: BotModelRoute = { api: "anthropic-messages", modelId: "claude-sonnet-5", input: ["text"], contextWindow: 200_000, maxOutputTokens: 8_192 };
const AGENT = {
  id: BOT, name: "Writing Bot", description: "", instructions: "Help the owner revise essays.", archived: false,
  selection: MATRIX_BOT_SELECTION, recipeRef: { recipeId: "writing-bot", version: "2026-09-27.1" },
  revision: 1, createdAt: CREATED, updatedAt: CREATED,
};
const SCHEDULED_SELECTION = { instanceId: "matrix_chatgpt_plan" as const, model: "fixture-scheduled",
  options: [{ id: "accountId", value: "fixture-account" }, { id: "grantRevision", value: "3" }] };
const SCHEDULED_ROUTE = { accessSourceId: "matrix_chatgpt_plan" as const,
  subscription: { accountId: "fixture-account", computerId: "fixture-computer", grantRevision: 3, peerId: "f2b7ba8f-009b-4603-8967-c3e6bdfb276e" },
  route: { ...ROUTE, api: "openai-responses" as const, modelId: SCHEDULED_SELECTION.model } };
const REFUSED = { status: "blocked", blockedReason: "capacity_unavailable", retryableBeforeDispatch: true };

type Dependencies = Parameters<typeof createBotTaskOrchestrator>[0];
type RunBotInput = { runtimeHandle: string; executionGeneration: string; command: { kind: string; runId: string } };

let db: Kysely<OwnerBotDatabase>;
let destroy: () => Promise<void>;

beforeEach(async () => {
  ({ db, destroy } = await createBotStateDatabase());
  await insertChat(db, CHAT);
  await createBotBindingsRepository(db).bindDirect({ ownerId: OWNER, botId: BOT, chatId: CHAT, now: CREATED });
});
afterEach(async () => { try { await destroy(); } finally { vi.restoreAllMocks(); } });

/** The real orchestrator over real bot state; the runtime, the model route and the agent file are doubles. */
function setup(options: { beforeRun: NonNullable<Dependencies["beforeRun"]>; agent(): typeof AGENT; resolveRoute?: Dependencies["resolveRoute"] }) {
  const registry = new BotRuntimeRegistry();
  const admission = {
    admit: vi.fn(async (request: Parameters<typeof registry.bind>[0]) => {
      const { expectedRootFingerprint: _fingerprint, signal: _signal, ...runtimeRequest } = request as typeof request & { expectedRootFingerprint?: string; signal?: AbortSignal };
      registry.bind({ ...runtimeRequest, runtimeHandle: RUNTIME, executionGeneration: "3", rootFingerprint: "f".repeat(64) });
      return { runtimeHandle: RUNTIME, executionGeneration: "3", rootFingerprint: "f".repeat(64) };
    }),
    release: vi.fn(async (handle: string) => { registry.release(handle); }),
    startRenewal: vi.fn(() => ({ stop: async () => undefined })),
  };
  /** The system prompt each worker loaded: what the run was actually told. */
  const prompts: string[] = [];
  const resolveRoute = vi.fn(options.resolveRoute ?? (async () => ({ route: ROUTE, accessSourceId: "matrix_included" as const })));
  const runBot = vi.fn(async (input: RunBotInput) => {
    if (input.command.kind !== "bot.run") return { ok: true as const, reply: {} };
    const binding = registry.lookupRun({ ...input, runId: input.command.runId })!;
    prompts.push((await orchestrator.runSource.loadRunSpec(binding)).systemPrompt);
    return { ok: true as const, reply: { runId: input.command.runId, status: "completed", toolActions: 0, sessionRevision: 1 } };
  });
  const orchestrator = createBotTaskOrchestrator({
    expectedOwnerId: OWNER,
    bindings: createBotBindingsRepository(db),
    transact: createBotStateTransactions(new ChatRepository(db as unknown as Kysely<ChatDatabase>)),
    agents: { get: vi.fn(async () => options.agent() as never) },
    recipes: createBotRecipeCatalog(),
    resolveRoute,
    admission: admission as never,
    registry,
    client: { runBot: runBot as never },
    beforeRun: options.beforeRun,
  });
  return { orchestrator, admission, resolveRoute, runBot, prompts };
}

function start(orchestrator: ReturnType<typeof setup>["orchestrator"], input: { runId?: string; signal?: AbortSignal; backgroundTaskId?: string; selection?: Parameters<ReturnType<typeof setup>["orchestrator"]["start"]>[0]["selection"] } = {}) {
  const text = "Tighten my intro.";
  return orchestrator.start({ ownerId: OWNER, chatId: CHAT, runId: input.runId ?? "run_turn1", text, parts: [{ type: "text", text }],
    selection: input.selection ?? MATRIX_BOT_SELECTION, signal: input.signal ?? new AbortController().signal,
    ...(input.backgroundTaskId ? { backgroundTaskId: input.backgroundTaskId } : {}) });
}

const tasks = () => db.selectFrom("bot_tasks").select(["status", "blocked_reason", "run_id"]).execute();

describe("a bot definition that is behind its saved source at run admission", () => {
  it("is brought up to date before it is read, so the run is told the settled instructions", async () => {
    const order: string[] = [];
    let agent = { ...AGENT, instructions: "Speak as the character saved last week." };
    const beforeRun = vi.fn(async () => {
      order.push("settle");
      agent = { ...AGENT, instructions: "Speak as the character saved a moment ago.", revision: 2 };
    });
    const x = setup({ beforeRun, agent: () => { order.push("read"); return agent; } });

    expect(await start(x.orchestrator).result).toEqual({ status: "completed" });
    expect(beforeRun).toHaveBeenCalledWith({ ownerId: OWNER, botId: BOT });
    expect(order[0]).toBe("settle");
    expect(order).toContain("read");
    expect(x.prompts).toHaveLength(1);
    expect(x.prompts[0]).toContain("Speak as the character saved a moment ago.");
    expect(x.prompts[0]).not.toContain("Speak as the character saved last week.");
  });

  it("refuses the turn as retryable when it cannot be brought up to date: no route, runtime or worker, and no prompt from the stale definition", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const x = setup({ beforeRun: async () => { throw new Error("instructions sync failed"); }, agent: () => AGENT });

    expect(await start(x.orchestrator).result).toEqual(REFUSED);
    expect(x.resolveRoute).not.toHaveBeenCalled();
    expect(x.admission.admit).not.toHaveBeenCalled();
    expect(x.runBot).not.toHaveBeenCalled();
    expect(x.prompts).toEqual([]);
    expect(await tasks()).toEqual([{ status: "blocked", blocked_reason: "capacity_unavailable", run_id: "run_turn1" }]);
  });

  it("reports a refused routine occurrence as a retry, and the retry runs it on the same task once the definition is settled", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const occurrence = await createBotTasksRepository(db).create({ ownerId: OWNER, botId: BOT, chatId: CHAT, now: CREATED });
    const agent = { ...AGENT, selection: SCHEDULED_SELECTION as never };
    let settles = false;
    const x = setup({ beforeRun: async () => { if (!settles) throw new Error("instructions sync failed"); }, agent: () => agent, resolveRoute: async () => SCHEDULED_ROUTE });
    const completeRun = vi.fn(async () => undefined);
    const adapter = createMatrixBotChatProviderAdapter({ orchestrator: x.orchestrator, stopRuntime: async () => undefined,
      routines: { prepareRun: async () => ({ backgroundTaskId: occurrence.taskId, selection: SCHEDULED_SELECTION, text: "approved" }), completeRun } });
    const events = adapter.start({ owner: { type: "personal", ownerId: OWNER }, chatId: CHAT, turnId: "cturn_1", runId: "run_behind", prompt: "approved",
      parts: [{ type: "text", text: "approved" }], selection: SCHEDULED_SELECTION, interactionMode: "default", permissionMode: "default", signal: new AbortController().signal } as never);
    for await (const _event of events) { /* drain */ }
    // The routine layer defers an occurrence reported this way instead of failing it and pausing the routine.
    expect(completeRun).toHaveBeenCalledWith(expect.anything(), REFUSED);
    expect(x.runBot).not.toHaveBeenCalled();

    settles = true;
    expect(await start(x.orchestrator, { runId: "run_settled", selection: SCHEDULED_SELECTION, backgroundTaskId: occurrence.taskId }).result).toEqual({ status: "completed" });
    expect(await tasks()).toEqual([{ status: "completed", blocked_reason: null, run_id: "run_settled" }]);
  });

  it("ends as cancelled when Stop arrives while it is being brought up to date, without reading the definition", async () => {
    const controller = new AbortController();
    const beforeRun = vi.fn(() => new Promise<void>(() => undefined));
    const read = vi.fn(() => AGENT);
    const x = setup({ beforeRun, agent: read });

    const handle = start(x.orchestrator, { signal: controller.signal });
    await vi.waitFor(() => expect(beforeRun).toHaveBeenCalled());
    controller.abort();
    expect(await handle.result).toEqual({ status: "cancelled" });
    expect(read).not.toHaveBeenCalled();
    expect(await tasks()).toEqual([]);
  });
});
