import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { MemoryListResponseSchema, MEMORY_MAX_PINNED, type MemoryRemember } from "@matrix-os/contracts";
import { MemoryRepository, memoryContentHash } from "../../../packages/gateway/src/memory/repository.js";
import { createMemoryRoutes } from "../../../packages/gateway/src/memory/routes.js";
import { createMemoryPort } from "../../../packages/gateway/src/memory/port.js";
import { MemoryNotStoredError } from "../../../packages/gateway/src/memory/errors.js";
import { createWs5TestApp } from "./ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
beforeEach(async () => { h = await createWs5TestApp(); memory = new MemoryRepository(h.fixture.db as never); });
afterEach(async () => { await h?.destroy(); });

const fact = (content: string, extra: Partial<MemoryRemember> = {}): MemoryRemember => ({
  content, kind: "preference", scope: "everywhere", state: "active", source: { kind: "chat", ref: "chat_plan", label: "Plan my week" }, ...extra,
});
const call = (path: string, method = "GET", body?: unknown) => h.app.request(path, {
  method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
});
const list = async (query = "") => MemoryListResponseSchema.parse(await (await call(`/api/memory${query}`)).json());

// Fault: memories leak across owners, or the same fact is stored twice.
it("stores one live memory per normalized text, scoped to its owner, with umem_ ids", async () => {
  const a = await memory.remember(h.owner(), fact("Prefers TypeScript"));
  const b = await memory.remember(h.owner(), fact("  prefers   typescript "));
  expect(a.created).toBe(true);
  expect(b).toMatchObject({ created: false, item: { id: a.item.id } });
  expect(a.item.id).toMatch(/^umem_/);
  await memory.remember({ type: "personal", ownerId: "user_other" }, fact("Prefers Rust"));
  const mine = await list();
  expect(mine.items.map((i) => i.content)).toEqual(["Prefers TypeScript"]);
  expect(mine.counts).toEqual({ all: 1, pinned: 0, about_you: 1, work: 0 });
});

// Fault: an edit from a stale tab silently overwrites a newer edit.
it("rejects a stale edit with 409 and the current revision, and keeps the newer text", async () => {
  const { item } = await memory.remember(h.owner(), fact("Works from Stockholm"));
  const first = await call(`/api/memory/${item.id}`, "PATCH", { baseRevision: item.revision, content: "Works from Gothenburg" });
  expect(first.status).toBe(200);
  const stale = await call(`/api/memory/${item.id}`, "PATCH", { baseRevision: item.revision, content: "Works from Malmö" });
  expect(stale.status).toBe(409);
  expect((await stale.json()).error).toEqual({ code: "conflict", message: "Changed elsewhere.", currentRevision: item.revision + 1 });
  expect((await list()).items[0]?.content).toBe("Works from Gothenburg");
});

// Fault: a forgotten memory is still read, or "don't learn it again" does not stop re-learning.
it("forgets softly, hides it from reads, suppresses re-learning, and Undo restores both", async () => {
  const { item } = await memory.remember(h.owner(), fact("Has a dog named Rex"));
  const forget = await call(`/api/memory/${item.id}/forget`, "POST", { baseRevision: item.revision, suppress: true, clientRequestId: "req_forget_rex" });
  expect(forget.status).toBe(200);
  const retry = await call(`/api/memory/${item.id}/forget`, "POST", { baseRevision: item.revision, suppress: true, clientRequestId: "req_forget_rex" });
  expect(retry.status).toBe(200);
  expect((await list()).items).toEqual([]);
  expect((await call(`/api/memory/${item.id}/usages`)).status).toBe(404);
  await expect(memory.remember(h.owner(), fact("has a dog named rex"))).rejects.toBeInstanceOf(MemoryNotStoredError);
  const { revision } = await forget.json();
  const restored = await call(`/api/memory/${item.id}/restore`, "POST", { baseRevision: revision });
  expect(restored.status).toBe(200);
  expect((await list()).items.map((i) => i.id)).toEqual([item.id]);
  const rows = await sql<{ count: string }>`SELECT count(*)::text AS count FROM memory_suppressions WHERE content_hash = ${memoryContentHash("Has a dog named Rex")}`.execute(h.fixture.db);
  expect(rows.rows[0]?.count).toBe("0");
});

it("forgets without suppression so Matrix may learn it again", async () => {
  const { item } = await memory.remember(h.owner(), fact("Likes tea"));
  await memory.forget(h.owner(), item.id, { baseRevision: item.revision, suppress: false, clientRequestId: "req_forget_tea" });
  expect((await memory.remember(h.owner(), fact("Likes tea"))).created).toBe(true);
});

// Fault: tabs, search or paging drop or duplicate rows; counts disagree with the rows.
it("filters by tab and search, pages with a stable cursor, and counts each tab", async () => {
  await memory.remember(h.owner(), fact("Deploys with fly", { kind: "fact", scope: "project", scopeRef: "matrix-os" }));
  await memory.remember(h.owner(), fact("Always run the linter first", { kind: "instruction" }));
  for (let i = 0; i < 7; i++) await memory.remember(h.owner(), fact(`Favourite number ${i}`));
  const first = await memory.list(h.owner(), { tab: "all" });
  await memory.update(h.owner(), first.items[3]!.id, { baseRevision: first.items[3]!.revision, pinned: true });
  const counts = (await list()).counts;
  expect(counts).toEqual({ all: 9, pinned: 1, about_you: 7, work: 2 });
  expect((await list("?tab=work")).items.map((i) => i.content).sort()).toEqual(["Always run the linter first", "Deploys with fly"]);
  expect((await list("?tab=pinned")).items).toHaveLength(1);
  expect((await list("?q=number%203")).items.map((i) => i.content)).toContain("Favourite number 3");
  expect((await list("?q=linter")).items.map((i) => i.content)).toEqual(["Always run the linter first"]);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await list(`?limit=4${cursor ? `&cursor=${cursor}` : ""}`);
    seen.push(...page.items.map((i) => i.id));
    cursor = page.nextCursor;
  } while (cursor);
  expect(seen).toHaveLength(9);
  expect(new Set(seen).size).toBe(9);
  expect(seen[0]).toBe(first.items[3]!.id);
});

it("keeps suggestions out of the main list until confirmed", async () => {
  const { item } = await memory.remember(h.owner(), fact("Might prefer dark mode", { state: "suggested" }));
  expect((await list()).items).toEqual([]);
  expect((await list()).suggestedCount).toBe(1);
  expect((await list("?state=suggested")).items.map((i) => i.id)).toEqual([item.id]);
  expect((await call(`/api/memory/${item.id}/confirm`, "POST", { baseRevision: item.revision })).status).toBe(200);
  expect((await list()).items.map((i) => i.id)).toEqual([item.id]);
});

// Fault: Pause does not stop learning; a pin beyond the cap is accepted.
it("pauses learning and enforces the 50-pinned cap", async () => {
  const paused = await call("/api/memory/settings", "PUT", { baseRevision: 0, paused: true });
  expect(await paused.json()).toEqual({ paused: true, revision: 1 });
  expect((await call("/api/memory/settings", "PUT", { baseRevision: 0, paused: false })).status).toBe(409);
  await expect(memory.remember(h.owner(), fact("Anything"))).rejects.toMatchObject({ reason: "paused" });
  expect((await list()).paused).toBe(true);
  await memory.setSettings(h.owner(), { baseRevision: 1, paused: false });
  for (let i = 0; i < MEMORY_MAX_PINNED; i++) await memory.remember(h.owner(), fact(`Pinned ${i}`, { pinned: true }));
  const extra = await memory.remember(h.owner(), fact("One more"));
  const response = await call(`/api/memory/${extra.item.id}`, "PATCH", { baseRevision: extra.item.revision, pinned: true });
  expect(response.status).toBe(409);
  expect((await response.json()).error.code).toBe("limit");
});

it("hides private memories from shared chats and rabbits through the port", async () => {
  const port = createMemoryPort(memory);
  await port.remember(h.owner(), fact("Salary is private", { scope: "private" }));
  await port.remember(h.owner(), fact("Uses pnpm", { scope: "project", scopeRef: "matrix-os" }));
  await port.remember(h.owner(), fact("Lives in Sweden"));
  const content = async (consumer: Parameters<typeof port.recallForConsumer>[1]) => (await port.recallForConsumer(h.owner(), consumer)).map((i) => i.content).sort();
  expect(await content({ kind: "chat", shared: false, projectId: "matrix-os" })).toEqual(["Lives in Sweden", "Salary is private", "Uses pnpm"]);
  expect(await content({ kind: "chat", shared: true })).toEqual(["Lives in Sweden"]);
  expect(await content({ kind: "rabbit", shared: false })).toEqual(["Lives in Sweden"]);
  expect((await port.suggest(h.owner(), fact("Maybe likes jazz"))).item.state).toBe("suggested");
});

it("validates ids and bodies, limits bodies, never echoes issues, and answers 503 when off", async () => {
  expect((await call("/api/memory/mem_rabbit123/usages")).status).toBe(404);
  expect((await call("/api/memory?limit=500")).status).toBe(400);
  expect((await call("/api/memory?tab=rabbits")).status).toBe(400);
  expect((await call("/api/memory?cursor=bm90LWpzb24")).status).toBe(400);
  const { item } = await memory.remember(h.owner(), fact("Short"));
  const bad = await call(`/api/memory/${item.id}`, "PATCH", { baseRevision: item.revision, content: "x".repeat(5_000) });
  expect(bad.status).toBe(400);
  expect(JSON.stringify(await bad.json())).not.toContain("issues");
  expect((await call(`/api/memory/${item.id}`, "PATCH", { baseRevision: item.revision, content: "x".repeat(9_000) })).status).toBe(413);
  expect((await call("/api/memory/settings", "PUT", { baseRevision: 0, paused: true, pad: "x".repeat(5_000) })).status).toBe(413);
  const off = createMemoryRoutes({ repository: memory, getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }), env: {} });
  expect((await off.request("/api/memory")).status).toBe(503);
  const missing = createMemoryRoutes({ repository: null, getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }), env: { MATRIX_FLAGS: "all" } });
  expect((await missing.request("/api/memory")).status).toBe(503);
});

// Fault: a page boundary inside one millisecond skips the rows written in the same millisecond.
it("pages through rows written within the same millisecond without skipping any", async () => {
  for (let i = 0; i < 4; i++) await memory.remember(h.owner(), fact(`Same moment ${i}`));
  await sql`UPDATE memory_items SET updated_at = '2026-12-01T00:00:00.000100Z'::timestamptz + (substr(content, 13)::int * interval '1 microsecond')`.execute(h.fixture.db);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await list(`?limit=1${cursor ? `&cursor=${cursor}` : ""}`);
    seen.push(...page.items.map((i) => i.content));
    cursor = page.nextCursor;
  } while (cursor && seen.length < 10);
  expect(seen).toEqual(["Same moment 3", "Same moment 2", "Same moment 1", "Same moment 0"]);
});

// Fault: Undo of Forget or Keep on a suggestion pushes past the pinned or active caps.
it("keeps the pinned and active caps on restore and confirm", async () => {
  const { item } = await memory.remember(h.owner(), fact("Pinned then forgotten", { pinned: true }));
  const forgotten = await memory.forget(h.owner(), item.id, { baseRevision: item.revision, suppress: false, clientRequestId: "req_mem_cap_forget" });
  for (let i = 0; i < MEMORY_MAX_PINNED; i++) await memory.remember(h.owner(), fact(`Pin ${i}`, { pinned: true }));
  const restored = await memory.restore(h.owner(), item.id, forgotten.revision);
  expect(restored.pinned).toBe(false);
  expect((await list()).counts.pinned).toBe(MEMORY_MAX_PINNED);
  const template = (await memory.list(h.owner(), { tab: "all", limit: 1 })).items[0]!;
  await sql`INSERT INTO memory_items (id, owner_type, owner_id, kind, content, content_hash, scope, source, state, updated_at)
    SELECT 'umem_bulk' || lpad(n::text, 6, '0'), owner_type, owner_id, kind, 'Bulk ' || n, 'h' || n, scope, source, 'active', now() - interval '1 day'
    FROM memory_items, generate_series(1, ${5_000 - 52}) n WHERE id = ${template.id}`.execute(h.fixture.db);
  const suggestion = await memory.remember(h.owner(), fact("Keep me", { state: "suggested" }));
  await memory.remember(h.owner(), fact("Fill the last slot"));
  await memory.confirm(h.owner(), suggestion.item.id, suggestion.item.revision);
  const active = await sql<{ count: string }>`SELECT count(*)::text AS count FROM memory_items WHERE state = 'active'`.execute(h.fixture.db);
  expect(Number(active.rows[0]!.count)).toBeLessThanOrEqual(5_000);
});

// Fault: newer memories from other projects crowd every eligible memory out of a chat's context.
it("filters consumer scope before the limit", async () => {
  const port = createMemoryPort(memory);
  await port.remember(h.owner(), fact("Matrix uses pnpm", { scope: "project", scopeRef: "matrix-os" }));
  for (let i = 0; i < 110; i++) await memory.remember(h.owner(), fact(`Other project fact ${i}`, { scope: "project", scopeRef: "other" }));
  const recalled = (await port.recallForConsumer(h.owner(), { kind: "chat", shared: false, projectId: "matrix-os" })).map((i) => i.content);
  expect(recalled).toEqual(["Matrix uses pnpm"]);
});

// Fault: at the pin cap, retrying a pinned remember of an already stored text fails instead of returning it.
it("returns an existing memory for a pinned remember retry at the pin cap", async () => {
  const first = await memory.remember(h.owner(), fact("Pinned already", { pinned: true }));
  for (let i = 0; i < MEMORY_MAX_PINNED - 1; i++) await memory.remember(h.owner(), fact(`Pin fill ${i}`, { pinned: true }));
  const again = await memory.remember(h.owner(), fact("Pinned already", { pinned: true }));
  expect(again).toMatchObject({ created: false, item: { id: first.item.id } });
});
