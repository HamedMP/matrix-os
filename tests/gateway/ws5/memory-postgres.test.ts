import { afterEach, beforeEach, expect, it } from "vitest";
import { sql, type Kysely } from "kysely";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createRealCollaborationTestDatabase } from "../collaboration-test-support.js";

// Real PostgreSQL with a pool: concurrent writers really run on separate connections.
const owner = { type: "personal" as const, ownerId: "user_ws5_owner" };
const source = { kind: "chat" as const, label: "Plan my week" };
let fixture: Awaited<ReturnType<typeof createRealCollaborationTestDatabase>>;
let memory: MemoryRepository;
beforeEach(async () => {
  fixture = await createRealCollaborationTestDatabase();
  await new ChatRepository(fixture.db).bootstrap();
  memory = new MemoryRepository(fixture.db as never);
});
afterEach(async () => { await fixture?.destroy(); });

it("lets exactly one of several concurrent edits on the same revision win", async () => {
  const { item } = await memory.remember(owner, { content: "Base", kind: "fact", source, state: "active" });
  const results = await Promise.allSettled(["A", "B", "C", "D"].map((text) =>
    memory.update(owner, item.id, { baseRevision: item.revision, content: `Edit ${text}` })));
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason.name === "MemoryConflictError")).toBe(true);
});

it("stores one live row when the same fact is learned concurrently", async () => {
  const results = await Promise.all(Array.from({ length: 6 }, () =>
    memory.remember(owner, { content: "Uses pnpm", kind: "fact", source, state: "active" })));
  expect(new Set(results.map((r) => r.item.id)).size).toBe(1);
  const rows = await sql<{ count: string }>`SELECT count(*)::text AS count FROM memory_items WHERE state <> 'forgotten'`.execute(fixture.db);
  expect(rows.rows[0]?.count).toBe("1");
});

it("applies a pause that commits first: a concurrent remember after it stores nothing", async () => {
  await memory.setSettings(owner, { baseRevision: 0, paused: true });
  await expect(memory.remember(owner, { content: "Late fact", kind: "fact", source, state: "active" })).rejects.toMatchObject({ reason: "paused" });
});

// Fault: Pause is acknowledged while a learn that already passed its Pause check commits after it.
it("acknowledges Pause only after an in-flight learn has committed, and refuses every later one", async () => {
  let learned!: () => void;
  let finish!: () => void;
  const pastPauseCheck = new Promise<void>((resolve) => { learned = resolve; });
  const hold = new Promise<void>((resolve) => { finish = resolve; });
  const learner = (fixture.db as never as Kysely<unknown>).transaction().execute(async (tx) => {
    await memory.remember(owner, { content: "Learned during the race", kind: "fact", source, state: "active" }, tx);
    learned();
    await hold;
  });
  await pastPauseCheck;
  const pause = memory.setSettings(owner, { baseRevision: 0, paused: true });
  const early = await Promise.race([pause.then(() => "acknowledged"), new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 750))]);
  finish();
  await learner;
  expect(await pause).toMatchObject({ paused: true });
  expect(early).toBe("waiting");
  await expect(memory.remember(owner, { content: "After pause", kind: "fact", source, state: "active" })).rejects.toMatchObject({ reason: "paused" });
});

it("imports legacy kernel memories once when two gateways race at boot", async () => {
  const { importLegacyKernelMemories } = await import("../../../packages/gateway/src/memory/legacy-kernel-import.js");
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: `legacy-${i}`, content: `Legacy fact ${i}`, category: "fact", createdAt: null }));
  const results = await Promise.all([0, 1, 2].map(() => importLegacyKernelMemories(fixture.db as never, owner, () => rows)));
  expect(results.reduce((sum, r) => sum + r.imported, 0)).toBe(20);
  const count = await sql<{ count: string }>`SELECT count(*)::text AS count FROM memory_items WHERE legacy_id IS NOT NULL`.execute(fixture.db);
  expect(count.rows[0]?.count).toBe("20");
});
