import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createDB, type MatrixDB } from "../../../packages/kernel/src/db.js";
import { createIpcServer } from "../../../packages/kernel/src/ipc-server.js";
import { createMemoryStore } from "../../../packages/kernel/src/memory.js";
import { liveKernelMemoryPort } from "../../../packages/kernel/src/memory-port.js";
import { createKernelMemoryPort } from "../../../packages/gateway/src/memory/kernel-port.js";
import { importLegacyKernelMemories } from "../../../packages/gateway/src/memory/legacy-kernel-import.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createWs5TestApp } from "./ws5-test-app.js";

const sdk = vi.hoisted(() => ({
  createSdkMcpServer: vi.fn((config: unknown) => config),
  tool: vi.fn((name: string, _description: string, _schema: unknown, handler: unknown) => ({ name, handler })),
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => sdk);

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => { vi.clearAllMocks(); h = await createWs5TestApp(); });
const homes: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  await h?.destroy();
});

type Tool = { name: string; handler: (input: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> };
async function kernelTools() {
  vi.stubEnv("MATRIX_FLAGS", "all");
  const port = createKernelMemoryPort(h.chats, "user_ws5_owner")!;
  // The legacy SQLite db is a sentinel: any use of it throws, proving the tools go through the port.
  const db = new Proxy({}, { get() { throw new Error("legacy SQLite memory store used"); } }) as MatrixDB;
  await createIpcServer(db, "/home/matrix/home", undefined, undefined, undefined, undefined, port);
  const tools = (sdk.createSdkMcpServer.mock.calls[0]?.[0] as { tools: Tool[] }).tools;
  return (name: string) => tools.find((tool) => tool.name === name)!.handler;
}

// Fault: kernel memories keep going to the SQLite store, so Memory never shows them and Pause does not apply.
it("routes kernel remember, recall, list and forget to the owner's Postgres memory", async () => {
  const tool = await kernelTools();
  const remembered = await tool("remember")({ content: "Prefers metric units", category: "preference" });
  expect(remembered.isError).toBeUndefined();
  expect(remembered.content[0]!.text).toContain("suggestion");
  const memory = new MemoryRepository(h.fixture.db as never);
  const suggested = (await memory.list(h.owner(), { state: "suggested" })).items;
  expect(suggested.map((item) => [item.content, item.kind, item.source.kind])).toEqual([["Prefers metric units", "preference", "app"]]);
  await memory.confirm(h.owner(), suggested[0]!.id, suggested[0]!.revision);
  expect((await tool("recall")({ query: "metric" })).content[0]!.text).toContain("Prefers metric units");
  expect((await tool("list_memories")({})).content[0]!.text).toContain("Prefers metric units");
  expect((await tool("forget")({ id: suggested[0]!.id })).isError).toBeUndefined();
  expect((await memory.list(h.owner(), {})).items).toEqual([]);
  expect((await tool("forget")({ id: "umem_doesnotexist" })).isError).toBe(true);
});

it("tells the kernel nothing was saved while memory is paused", async () => {
  const tool = await kernelTools();
  await new MemoryRepository(h.fixture.db as never).setSettings(h.owner(), { baseRevision: 0, paused: true });
  const result = await tool("remember")({ content: "Anything" });
  expect(result).toMatchObject({ isError: true, content: [{ text: "The owner paused memory. Nothing was saved." }] });
});

it("has no port without a chat database or a valid owner id", () => {
  expect(createKernelMemoryPort(null, "user_ws5_owner")).toBeUndefined();
  expect(createKernelMemoryPort(h.chats, undefined)).toBeUndefined();
  expect(createKernelMemoryPort(h.chats, "../../etc")).toBeUndefined();
});

// Fault (Greptile #4156): the kernel prompt and recall included every project's project-scoped memories.
it("keeps project-scoped memories out of kernel recall and listing", async () => {
  const tool = await kernelTools();
  const memory = new MemoryRepository(h.fixture.db as never);
  await memory.remember(h.owner(), { content: "Deploy key for project B", kind: "fact", scope: "project", scopeRef: "proj_b", source: { kind: "chat", label: "x" }, state: "active" });
  await memory.remember(h.owner(), { content: "Deploy carefully everywhere", kind: "fact", source: { kind: "chat", label: "x" }, state: "active" });
  const listed = (await tool("list_memories")({})).content[0]!.text;
  expect(listed).toContain("Deploy carefully everywhere");
  expect(listed).not.toContain("project B");
  expect((await tool("recall")({ query: "deploy" })).content[0]!.text).not.toContain("project B");
});

// Fault: with the Studio flags off, owners lose the shipped kernel remember (the Postgres port refuses by default).
it("keeps the legacy kernel store when the flags are off and nothing was imported", async () => {
  vi.stubEnv("MATRIX_FLAGS", "");
  expect(await createKernelMemoryPort(h.chats, "user_ws5_owner", {})!.active()).toBe(false);
  const { db, tool } = await legacyTools({});
  await tool("remember")({ content: "Lives in Stockholm" });
  expect(createMemoryStore(db).listAll().map((row) => row.content)).toEqual(["Lives in Stockholm"]);
  expect((await tool("recall")({ query: "Stockholm" })).content[0]!.text).toContain("Lives in Stockholm");
});

/** Kernel tools over a real legacy SQLite store; optionally it holds one fact that was imported into Postgres and forgotten there. */
async function legacyTools(env: Record<string, string>, importedAndForgotten = false) {
  const db = createDB();
  const home = resolve(mkdtempSync(join(tmpdir(), "ws5-kernel-memory-")));
  homes.push(home);
  if (importedAndForgotten) {
    createMemoryStore(db).remember("Lives in Stockholm", { category: "fact" });
    await importLegacyKernelMemories(h.fixture.db as never, h.owner(), () => createMemoryStore(db).listAll({ limit: 5_000 }));
    const memory = new MemoryRepository(h.fixture.db as never);
    const item = (await memory.list(h.owner(), {})).items[0]!;
    await memory.forget(h.owner(), item.id, { baseRevision: item.revision, suppress: false, clientRequestId: "req_mem_kernel_forget" });
  }
  await createIpcServer(db, home, undefined, undefined, undefined, undefined, createKernelMemoryPort(h.chats, "user_ws5_owner", env));
  const tools = (sdk.createSdkMcpServer.mock.calls.at(-1)?.[0] as { tools: Tool[] }).tools;
  return { db, tool: (name: string) => tools.find((item) => item.name === name)!.handler };
}

// Fault: memory_search still reads the SQLite copy, so the model gets a fact the owner forgot in Memory.
it("keeps a forgotten fact out of memory_search after the legacy import", async () => {
  const { tool } = await legacyTools({ MATRIX_FLAGS: "all" }, true);
  for (const scope of ["all", "memories"]) {
    expect((await tool("memory_search")({ query: "Stockholm", scope })).content[0]!.text).not.toContain("Stockholm");
  }
  const memory = new MemoryRepository(h.fixture.db as never);
  await memory.remember(h.owner(), { content: "Prefers metric units", kind: "preference", source: { kind: "chat", label: "x" }, state: "active" });
  expect((await tool("memory_search")({ query: "metric" })).content[0]!.text).toContain("[preference] Prefers metric units");
});

// Fault: turning the Studio flag off after the import sends every kernel memory tool back to the stale SQLite copy.
it("stays on Postgres after the legacy import even with the flags off", async () => {
  const { db, tool } = await legacyTools({}, true);
  expect((await tool("recall")({ query: "Stockholm" })).content[0]!.text).not.toContain("Stockholm");
  expect((await tool("list_memories")({})).content[0]!.text).not.toContain("Stockholm");
  expect((await tool("memory_search")({ query: "Stockholm" })).content[0]!.text).not.toContain("Stockholm");
  await tool("remember")({ content: "Owns a red bicycle" });
  expect(createMemoryStore(db).listAll().map((row) => row.content)).toEqual(["Lives in Stockholm"]);
});

// Fault: the system prompt lists the SQLite memories again once the flag is off.
it("gives the prompt the Postgres port after the import and the legacy store before it", async () => {
  expect(await liveKernelMemoryPort(createKernelMemoryPort(h.chats, "user_ws5_owner", {}))).toBeUndefined();
  await importLegacyKernelMemories(h.fixture.db as never, h.owner(), () => []);
  expect(await liveKernelMemoryPort(createKernelMemoryPort(h.chats, "user_ws5_owner", {}))).toBeDefined();
});

// Fault: the category argument is ignored on Postgres, so a request for preferences returns facts too.
it("filters recall and list by category before the limit", async () => {
  const tool = await kernelTools();
  const memory = new MemoryRepository(h.fixture.db as never);
  await memory.remember(h.owner(), { content: "Prefers metric units", kind: "preference", source: { kind: "chat", label: "x" }, state: "active" });
  await memory.remember(h.owner(), { content: "Lives in metric Sweden", kind: "fact", source: { kind: "chat", label: "x" }, state: "active" });
  const prefs = JSON.parse((await tool("list_memories")({ category: "preference" })).content[0]!.text) as Array<{ content: string }>;
  expect(prefs.map((item) => item.content)).toEqual(["Prefers metric units"]);
  const recalled = JSON.parse((await tool("recall")({ query: "metric", category: "fact" })).content[0]!.text) as Array<{ content: string }>;
  expect(recalled.map((item) => item.content)).toEqual(["Lives in metric Sweden"]);
});
