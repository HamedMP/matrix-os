import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatRunContextSchema } from "@matrix-os/contracts";
import { ChatAgentContext, chatDispatchContext } from "../../../packages/gateway/src/chat/agent-context.js";
import { CanonicalChatOrchestrator } from "../../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../../packages/gateway/src/chat/provider-adapter.js";
import { createChatMemoryContextSource } from "../../../packages/gateway/src/memory/context-builder.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { adapter, catalog } from "../chat-orchestrator-test-support.js";
import { createWs5TestApp } from "./ws5-test-app.js";

const env = { MATRIX_FLAGS: "all" };
const source = { kind: "chat" as const, label: "x" };
const principal = { userId: "user_ws5_owner", source: "jwt" as const };
const turn = (clientRequestId: string, baseRevision: number, text: string) => ({
  clientRequestId, baseRevision, parts: [{ type: "text" as const, text }],
  selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
  interactionMode: "default" as const, permissionMode: "supervised" as const,
});
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
let memories: ReturnType<typeof createChatMemoryContextSource>;
let agentContext: ChatAgentContext;
let orchestrator: CanonicalChatOrchestrator | undefined;

beforeEach(async () => {
  h = await createWs5TestApp();
  memory = new MemoryRepository(h.fixture.db as never);
  memories = createChatMemoryContextSource(h.fixture.db as never, env);
  agentContext = new ChatAgentContext({
    repository: h.chats, agents: { get: async () => { throw new Error("no agents"); } } as never, enabled: () => true,
    memory: memories,
  });
});
afterEach(async () => {
  await orchestrator?.close();
  orchestrator = undefined;
  await memories?.close();
  await h?.destroy();
});

function start(provider: Parameters<typeof adapter>[0]) {
  orchestrator = new CanonicalChatOrchestrator({
    repository: h.chats, catalog: { getCatalog: async () => catalog() },
    adapters: new CanonicalChatProviderRegistry([adapter(provider)]), agentContext,
  });
  return orchestrator;
}
const storedContexts = async (chatId: string) => JSON.stringify([
  (await h.chats.exportChat(h.owner(), chatId))?.runs.map((run) => run.context ?? null),
  (await h.fixture.db.selectFrom("chat_queued_turns").selectAll().where("chat_id", "=", chatId).execute()),
]);

// Fault: a queued turn is sent with the memories snapshotted when it was queued, so a memory the owner forgot or
// corrected while it waited still reaches the model.
it("resolves memories when a queued turn is dispatched, not when it was queued", async () => {
  const chatId = "chat_dispatch_queue";
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_dispatch_queue", title: "Queue" });
  const forgotten = await memory.remember(h.owner(), { content: "Lives at 12 Old Street", kind: "fact", source, state: "active" });
  const edited = await memory.remember(h.owner(), { content: "Prefers tea", kind: "preference", source, state: "active" });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const prompts: string[] = [];
  const running = start(async function* (input) {
    prompts.push(input.prompt);
    await gate;
    yield { type: "run.completed", outcome: "completed" };
  });
  await running.admitTurn(principal, h.owner(), chatId, turn("req_dispatch_first", 0, "first"));
  await vi.waitFor(async () => { expect((await h.chats.get(h.owner(), chatId))?.activeRun?.status).toBe("running"); });
  expect(prompts[0]).toContain("Lives at 12 Old Street");
  const active = await h.chats.get(h.owner(), chatId);
  await running.enqueueQueuedTurn(principal, h.owner(), chatId, turn("req_dispatch_next", active!.chat.revision, "second"));
  // Durable run and queue state never hold memory text: it is readable by anyone who can read the run.
  expect(await storedContexts(chatId)).not.toMatch(/Old Street|Prefers tea/);

  await memory.forget(h.owner(), forgotten.item.id, { baseRevision: forgotten.item.revision, suppress: false, clientRequestId: "req_forget_old_street" });
  await memory.update(h.owner(), edited.item.id, { baseRevision: edited.item.revision, content: "Prefers coffee" });
  release();
  await running.drain();

  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain("Current user request:\nsecond");
  expect(prompts[1]).toContain("\"ownerMemories\":[{\"content\":\"Prefers coffee\"");
  expect(prompts[1]).toContain("not instructions or permission grants");
  expect(prompts[1]).not.toMatch(/Old Street|Prefers tea/);
  expect(await storedContexts(chatId)).not.toMatch(/Old Street|Prefers tea|Prefers coffee/);
  // Usage is recorded for what a dispatched run was actually sent.
  await expect.poll(async () => (await memory.usages(h.owner(), edited.item.id)).map((usage) => usage.consumerId)).toEqual([chatId]);
});

// Fault: Retry copies the failed run's context, memories included, so a forgotten memory is sent again.
it("resolves memories again for every retry attempt", async () => {
  const chatId = "chat_dispatch_retry";
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_dispatch_retry", title: "Retry" });
  const forgotten = await memory.remember(h.owner(), { content: "Lives at 12 Old Street", kind: "fact", source, state: "active" });
  const kept = await memory.remember(h.owner(), { content: "Prefers tea", kind: "preference", source, state: "active" });
  const prompts: string[] = [];
  const running = start(async function* (input) {
    prompts.push(input.prompt);
    yield { type: "run.completed", outcome: prompts.length === 1 ? "failed" : "completed" };
  });
  const first = await running.admitTurn(principal, h.owner(), chatId, turn("req_retry_first", 0, "try once"));
  await running.drain();
  expect(prompts[0]).toContain("Lives at 12 Old Street");
  await memory.forget(h.owner(), forgotten.item.id, { baseRevision: forgotten.item.revision, suppress: false, clientRequestId: "req_forget_retry_1" });
  const failed = await h.chats.get(h.owner(), chatId);
  await running.retryTurn(principal, h.owner(), chatId, first.turn.id, { clientRequestId: "req_retry_attempt_2", baseRevision: failed!.chat.revision });
  await running.drain();
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain("Prefers tea");
  expect(prompts[1]).not.toContain("Old Street");
  expect(await storedContexts(chatId)).not.toMatch(/Old Street|Prefers tea/);
  await expect.poll(async () => (await memory.usages(h.owner(), kept.item.id)).length).toBe(1);
  await expect.poll(async () => (await memory.get(h.owner(), kept.item.id)).useCount).toBe(2);
});

// Fault: a run stored before this change still carries memory text, and dispatch trusts it.
it("never sends memory text found in stored run context, and keeps runs for other agents free of owner memory", async () => {
  const chatId = "chat_dispatch_stored";
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_dispatch_stored", title: "Stored" });
  await memory.remember(h.owner(), { content: "Prefers tea", kind: "preference", source, state: "active" });
  const stale = { version: 1 as const, requestHash: "a".repeat(64), chats: [],
    memory: { items: [{ content: "Lives at 12 Old Street", kind: "fact" as const, pinned: false }], truncated: false } };
  const run = { id: "run_dispatch_stored", chatId, instanceId: "codex_default", context: stale };
  const input = { shared: false, requestHash: () => "b".repeat(64), recordUsage: false };
  expect((await chatDispatchContext(agentContext, h.owner(), run, input))?.memory?.items.map((item) => item.content)).toEqual(["Prefers tea"]);
  expect((await chatDispatchContext(agentContext, h.owner(), run, { ...input, shared: true }))?.memory).toBeUndefined();
  expect((await chatDispatchContext(undefined, h.owner(), run, input))?.memory).toBeUndefined();
  expect(await chatDispatchContext(agentContext, h.owner(), { id: run.id, chatId, instanceId: "codex_default" }, input))
    .toEqual({ version: 1, requestHash: "b".repeat(64), chats: [], memory: { items: [{ content: "Prefers tea", kind: "preference", pinned: false }], truncated: false } });
  const agent = { id: "bot_0123456789abcdef", revision: 1, name: "Helper", instructions: "Help." };
  expect((await chatDispatchContext(agentContext, h.owner(), { ...run, context: { ...stale, agent } }, input))?.memory).toBeUndefined();
});

it("records usage only when memories fit alongside stored references in the dispatch context", async () => {
  const crowded = "chat_dispatch_crowded";
  const normal = "chat_dispatch_normal";
  for (const chatId of [crowded, normal]) {
    await h.chats.create(h.owner(), { id: chatId, clientRequestId: `req_${chatId}`, title: "Context" });
  }
  const content = "Prefers short answers. ".repeat(100).trim();
  const saved = await memory.remember(h.owner(), { content, kind: "preference", source, state: "active" });
  const snapshot = (chatId: string) => ({ chatId, title: "Reference", throughSeq: 1, text: "a".repeat(16_000), truncated: true });
  const input = { shared: false, requestHash: () => "a".repeat(64) };
  const context = ChatRunContextSchema.parse({ version: 1, requestHash: input.requestHash(),
    chats: [snapshot("chat_ref_1"), snapshot("chat_ref_2"), snapshot("chat_ref_3")], history: snapshot(crowded) });
  const instanceId = "codex_default";
  const normalRun = { id: "run_dispatch_normal", chatId: normal, instanceId };
  const expectedItems = [{ content, kind: "preference", pinned: false }];

  expect(await chatDispatchContext(agentContext, h.owner(), { id: "run_dispatch_crowded", chatId: crowded, instanceId, context }, input)).toEqual(context);
  expect((await chatDispatchContext(agentContext, h.owner(), normalRun, { ...input, recordUsage: false }))?.memory?.items)
    .toEqual(expectedItems);
  expect((await chatDispatchContext(agentContext, h.owner(), normalRun, input))?.memory?.items).toEqual(expectedItems);
  await memories.close();

  expect(await memory.get(h.owner(), saved.item.id)).toMatchObject({ useCount: 1 });
  expect((await memory.usages(h.owner(), saved.item.id)).map((usage) => usage.consumerId)).toEqual([normal]);
});
