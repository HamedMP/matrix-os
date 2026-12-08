import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { importLegacyKernelMemories, type LegacyKernelMemory } from "../../../packages/gateway/src/memory/legacy-kernel-import.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createWs5TestApp } from "./ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
beforeEach(async () => { h = await createWs5TestApp(); memory = new MemoryRepository(h.fixture.db as never); });
afterEach(async () => { await h?.destroy(); });

const legacy: LegacyKernelMemory[] = [
  { id: "mem-1", content: "Prefers dark mode", category: "preference", createdAt: "2026-10-01T10:00:00Z" },
  { id: "mem-2", content: "Lives in Stockholm", category: "fact", createdAt: null },
  { id: "mem-3", content: "  prefers   DARK mode ", category: "context", createdAt: "2026-10-02T10:00:00Z" },
  { id: "mem-4", content: "", category: null, createdAt: null },
];

// Fault: an upgrade loses the kernel's memories, or a restart imports them twice.
it("imports kernel memories once, as active legacy memories, and skips later boots", async () => {
  const read = vi.fn(() => legacy);
  const first = await importLegacyKernelMemories(h.fixture.db as never, h.owner(), read);
  expect(first).toEqual({ imported: 2, skipped: false });
  const items = (await memory.list(h.owner(), {})).items;
  expect(items.map((item) => [item.content, item.kind, item.source.kind]).sort()).toEqual([
    ["Lives in Stockholm", "fact", "legacy_kernel"], ["Prefers dark mode", "preference", "legacy_kernel"],
  ]);
  expect(await importLegacyKernelMemories(h.fixture.db as never, h.owner(), read)).toEqual({ imported: 0, skipped: true });
  expect(read).toHaveBeenCalledTimes(1);
});

// Fault: a failed import is marked done, so the memories are never imported.
it("retries on the next boot when reading the legacy store fails", async () => {
  await expect(importLegacyKernelMemories(h.fixture.db as never, h.owner(), () => { throw new Error("sqlite busy"); })).rejects.toThrow();
  expect((await importLegacyKernelMemories(h.fixture.db as never, h.owner(), () => legacy)).imported).toBe(2);
});

// Fault: a fact the owner forgot for good in Postgres comes back from the legacy store on first import.
it("skips legacy memories the owner already suppressed", async () => {
  const { item } = await memory.remember(h.owner(), { content: "Lives in Stockholm", kind: "fact", source: { kind: "chat", label: "x" }, state: "active" });
  await memory.forget(h.owner(), item.id, { baseRevision: item.revision, suppress: true, clientRequestId: "req_mem_legacy_supp" });
  expect(await importLegacyKernelMemories(h.fixture.db as never, h.owner(), () => legacy)).toEqual({ imported: 1, skipped: false });
  expect((await memory.list(h.owner(), {})).items.map((row) => row.content)).toEqual(["Prefers dark mode"]);
});
