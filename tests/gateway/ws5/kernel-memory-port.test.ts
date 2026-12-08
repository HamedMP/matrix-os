import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MatrixDB } from "../../../packages/kernel/src/db.js";
import { createIpcServer } from "../../../packages/kernel/src/ipc-server.js";
import { createKernelMemoryPort } from "../../../packages/gateway/src/memory/kernel-port.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createWs5TestApp } from "./ws5-test-app.js";

const sdk = vi.hoisted(() => ({
  createSdkMcpServer: vi.fn((config: unknown) => config),
  tool: vi.fn((name: string, _description: string, _schema: unknown, handler: unknown) => ({ name, handler })),
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => sdk);

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => { vi.clearAllMocks(); h = await createWs5TestApp(); });
afterEach(async () => { vi.unstubAllEnvs(); await h?.destroy(); });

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

// Fault: with the Studio flags off, owners lose the shipped kernel remember (the Postgres port refuses by default).
it("keeps the legacy kernel store when the flags are off", () => {
  vi.stubEnv("MATRIX_FLAGS", "");
  expect(createKernelMemoryPort(h.chats, "user_ws5_owner", {})).toBeUndefined();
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
