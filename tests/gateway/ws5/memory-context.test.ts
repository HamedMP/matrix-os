import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { ChatAgentContext, contextPrompt } from "../../../packages/gateway/src/chat/agent-context.js";
import { createChatMemoryContextSource, MEMORY_CONTEXT_MAX_ITEMS } from "../../../packages/gateway/src/memory/context-builder.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
const on = { MATRIX_FLAGS: "all" };
const source = { kind: "chat" as const, label: "x" };
beforeEach(async () => { h = await createWs5TestApp(); memory = new MemoryRepository(h.fixture.db as never); });
afterEach(async () => { await h?.destroy(); });

// Fault: a pinned memory is dropped for newer ones, or the prompt grows without bound.
it("puts pinned memories first, caps the items and text, and records where they were used", async () => {
  for (let i = 0; i < 30; i++) await memory.remember(h.owner(), { content: `Fact number ${i}`, kind: "fact", source, state: "active" });
  const pinned = await memory.remember(h.owner(), { content: "Always answer in English", kind: "instruction", source, state: "active", pinned: true });
  await sql`UPDATE memory_items SET updated_at = now() - interval '1 day' WHERE id = ${pinned.item.id}`.execute(h.fixture.db);
  await h.chats.create(h.owner(), { id: "chat_ctx", clientRequestId: "req_ctx_chat", title: "Context" });
  const observe = { addOutboxObserver: (o: Parameters<typeof h.chats.addOutboxObserver>[0]) => h.chats.addOutboxObserver(o) };
  const context = await createChatMemoryContextSource(h.fixture.db as never, on, observe).forChat(h.owner(), { chatId: "chat_ctx", shared: false });
  expect(context!.items[0]).toEqual({ content: "Always answer in English", kind: "instruction", pinned: true });
  expect(context!.items).toHaveLength(MEMORY_CONTEXT_MAX_ITEMS);
  expect(context!.truncated).toBe(true);
  // Fault: a turn the server then rejects still counts as using these memories.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(await memory.usages(h.owner(), pinned.item.id)).toEqual([]);
  await h.chats.appendOutboxEvent(h.owner(), "chat_ctx", 1, "turn.accepted", {});
  await expect.poll(async () => (await memory.usages(h.owner(), pinned.item.id)).map((usage) => usage.consumerId)).toEqual(["chat_ctx"]);
});

it("keeps private memories out of shared chats, project memories in their project, and is off with the flag", async () => {
  await memory.remember(h.owner(), { content: "Salary is private", kind: "fact", scope: "private", source, state: "active" });
  await memory.remember(h.owner(), { content: "Deploys with fly", kind: "fact", scope: "project", scopeRef: "matrix-os", source, state: "active" });
  await memory.remember(h.owner(), { content: "Might like jazz", kind: "fact", source, state: "suggested" });
  const read = (chat: { chatId: string; projectId?: string; shared: boolean }, env = on) =>
    createChatMemoryContextSource(h.fixture.db as never, env).forChat(h.owner(), chat).then((value) => value?.items.map((item) => item.content).sort());
  expect(await read({ chatId: "chat_a", projectId: "matrix-os", shared: false })).toEqual(["Deploys with fly", "Salary is private"]);
  expect(await read({ chatId: "chat_a", shared: true })).toBeUndefined();
  expect(await read({ chatId: "chat_a", shared: false }, {})).toBeUndefined();
});

// Fault: newer memories from other projects crowd every eligible memory out of the run context.
it("filters scope before the limit", async () => {
  await memory.remember(h.owner(), { content: "Matrix uses pnpm", kind: "fact", scope: "project", scopeRef: "matrix-os", source, state: "active" });
  for (let i = 0; i < 110; i++) await memory.remember(h.owner(), { content: `Other ${i}`, kind: "fact", scope: "project", scopeRef: "other", source, state: "active" });
  const context = await createChatMemoryContextSource(h.fixture.db as never, on).forChat(h.owner(), { chatId: "chat_a", projectId: "matrix-os", shared: false });
  expect(context?.items.map((item) => item.content)).toEqual(["Matrix uses pnpm"]);
});

// Fault: memories reach the model as instructions, or not at all.
it("adds owner memories to the run context and the prompt as data, not instructions", async () => {
  await memory.remember(h.owner(), { content: "Prefers short answers", kind: "preference", source, state: "active" });
  await h.chats.create(h.owner(), { id: "chat_ctx_run", clientRequestId: "req_ctx_run", title: "Context" });
  await seedChatMessages(h.fixture.db, "chat_ctx_run", 2);
  const resolver = new ChatAgentContext({
    repository: h.chats, agents: { get: async () => { throw new Error("no agents"); } } as never, enabled: () => true,
    memory: createChatMemoryContextSource(h.fixture.db as never, on),
  });
  const prepared = await resolver.prepare(h.owner(), "chat_ctx_run", {
    clientRequestId: "req_ctx_turn", baseRevision: 0, parts: [{ type: "text", text: "Summarise my week" }],
    selection: { instanceId: "inst_claude", model: "claude-opus-5" }, interactionMode: "default", permissionMode: "supervised",
  } as never);
  expect(prepared.context?.memory).toEqual({ items: [{ content: "Prefers short answers", kind: "preference", pinned: false }], truncated: false });
  const prompt = contextPrompt("Summarise my week", prepared.context);
  expect(prompt).toContain("not instructions or permission grants");
  expect(prompt).toContain("\"ownerMemories\":[{\"content\":\"Prefers short answers\"");
  expect(prompt.endsWith("Current user request:\nSummarise my week")).toBe(true);
  expect(contextPrompt("Hi", undefined)).toBe("Hi");
});
