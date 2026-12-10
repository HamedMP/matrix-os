/**
 * Attention shelves (Hamed 14:3x) on a real platform database. Outcomes: snooze/settle/archive commit per owner and
 * item; a repeat visit or archive writes nothing and leaves undo intact; undo restores the state before one change,
 * only while nothing changed since; one owner never reads, lists, counts or undoes another's items; lists page in
 * shelf order without gaps or repeats (long agent ids included); archived counts follow scope tags; the per-owner
 * item cap, event pruning and concurrent writers on one item hold.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import { AttentionListInputSchema, type AttentionItemRef } from "@matrix-os/contracts/studio";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { migrateStudioAttention } from "../../packages/platform/src/studio-attention/migration.js";
import {
  createStudioAttentionRepository,
  STUDIO_ATTENTION_EVENT_LIMIT,
  type StudioAttentionDatabase,
} from "../../packages/platform/src/studio-attention/repository.js";
import { createStudioAttentionHandlers } from "../../packages/platform/src/studio-attention/operations.js";

let db: PlatformDB;
const alice = "user_alice";
const bob = "user_bob";
let clock = Date.parse("2026-12-10T10:00:00.000Z");
const now = () => new Date(clock);
const at = (minutes: number) => new Date(Date.parse("2026-12-10T10:00:00.000Z") + minutes * 60_000).toISOString();

beforeEach(async () => {
  clock = Date.parse("2026-12-10T10:00:00.000Z");
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  await migrateStudioAttention(db.kysely as never);
});
afterEach(async () => { await destroyTestPlatformDb(db); });

const repo = (options: { maxItems?: number; eventLimit?: number; onCommitted?: (owner: string, item: AttentionItemRef, revision: number) => void } = {}) =>
  createStudioAttentionRepository(db.kysely as unknown as Kysely<StudioAttentionDatabase>, { now, ...options });

const chat = (id: string, computerId = "local"): AttentionItemRef => ({ kind: "chat", computerId, chatId: id });
const agent = (id: string): AttentionItemRef => ({ kind: "agent", computerId: "local", nodeId: id });
const tick = (minutes = 1) => { clock += minutes * 60_000; };

describe("studio attention store", () => {
  it("snoozes, settles and archives per owner and item, and get returns only stored items", async () => {
    const r = repo();
    const snoozed = await r.set(alice, { item: chat("c1"), action: { type: "snooze", until: at(60) } });
    expect(snoozed).toMatchObject({ status: "committed", state: { snoozedUntil: at(60), revision: 1 } });
    tick();
    await r.set(alice, { item: chat("c2"), action: { type: "archive" }, scopes: ["project:p1"] });
    const got = await r.get(alice, [chat("c1"), chat("c2"), chat("c3")]);
    expect(got.map((s) => [s.item, s.revision])).toEqual([[chat("c1"), 1], [chat("c2"), 1]]);
    expect(await r.get(bob, [chat("c1")])).toEqual([]);
  });

  it("treats a repeat visit and a repeat archive as no-ops that keep undo working", async () => {
    const r = repo();
    const first = await r.set(alice, { item: chat("c1"), action: { type: "settle", reason: "visit", activityAt: at(-5) } });
    if (first.status !== "committed") throw new Error("expected commit");
    tick();
    const again = await r.set(alice, { item: chat("c1"), action: { type: "settle", reason: "visit", activityAt: at(-5) } });
    expect(again).toMatchObject({ status: "committed", eventId: null, state: { revision: 1 } });
    const undone = await r.undo(alice, first.eventId!);
    expect(undone).toMatchObject({ status: "committed", state: { settledAt: null, revision: 2 } });
  });

  it("undoes one change only while the item is still at that change's revision, and only for its owner", async () => {
    const r = repo();
    const archived = await r.set(alice, { item: chat("c1"), action: { type: "archive" } });
    if (archived.status !== "committed") throw new Error("expected commit");
    expect(await r.undo(bob, archived.eventId!)).toEqual({ status: "not_found" });
    tick();
    await r.set(alice, { item: chat("c1"), action: { type: "settle", reason: "manual" } });
    expect(await r.undo(alice, archived.eventId!)).toEqual({ status: "conflict" });
    expect(await r.undo(alice, "00000000-0000-4000-8000-000000000000")).toEqual({ status: "not_found" });
  });

  it("an undo of the first change restores the default state without reusing revisions", async () => {
    const r = repo();
    const archived = await r.set(alice, { item: chat("c1"), action: { type: "archive" } });
    if (archived.status !== "committed") throw new Error("expected commit");
    const undone = await r.undo(alice, archived.eventId!);
    expect(undone).toMatchObject({ status: "committed", state: { archivedAt: null, revision: 2 } });
    if (undone.status !== "committed") return;
    // The undo is itself undoable: archive comes back.
    expect(await r.undo(alice, undone.eventId!)).toMatchObject({ status: "committed", state: { archivedAt: at(0), revision: 3 } });
  });

  it("refuses a snooze in the past as invalid and writes nothing", async () => {
    const r = repo();
    expect(await r.set(alice, { item: chat("c1"), action: { type: "snooze", until: at(-1) } })).toEqual({ status: "invalid" });
    expect(await r.get(alice, [chat("c1")])).toEqual([]);
  });

  it("lists each shelf in order and pages without gaps or repeats, long agent ids included", async () => {
    const r = repo();
    const long = (n: number) => `run:${"x".repeat(380)}${n}`;
    for (let i = 0; i < 5; i += 1) {
      await r.set(alice, { item: agent(long(i)), action: { type: "settle", reason: "visit" } });
      tick();
    }
    await r.set(alice, { item: chat("archived"), action: { type: "archive" } });
    await r.set(alice, { item: chat("settled-then-archived"), action: { type: "settle", reason: "visit" } });
    await r.set(alice, { item: chat("settled-then-archived"), action: { type: "archive" } });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await r.list(alice, { shelf: "settled", limit: 2, ...(cursor ? { cursor } : {}) });
      if (page.status !== "ok") throw new Error("expected page");
      seen.push(...page.states.map((s) => (s.item.kind === "agent" ? s.item.nodeId.slice(-1) : s.item.kind)));
      if (page.nextCursor) expect(AttentionListInputSchema.safeParse({ shelf: "settled", cursor: page.nextCursor }).success).toBe(true);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(["4", "3", "2", "1", "0"]);
    const today = await r.list(alice, { shelf: "settled", since: at(3) });
    expect(today.status === "ok" && today.states.length).toBe(2);
    const archive = await r.list(alice, { shelf: "archived" });
    expect(archive.status === "ok" && archive.states.map((s) => s.item.kind === "chat" && s.item.chatId)).toEqual(["settled-then-archived", "archived"]);
    expect(await r.list(bob, { shelf: "settled" })).toEqual({ status: "ok", states: [], nextCursor: null });
    expect(await r.list(alice, { shelf: "settled", cursor: "bm90LWpzb24" })).toEqual({ status: "invalid" });
  });

  it("lists snoozes soonest first with until-reply last, filtered by scope", async () => {
    const r = repo();
    await r.set(alice, { item: chat("reply"), action: { type: "snooze", until: "until-reply" }, scopes: ["project:p1"] });
    await r.set(alice, { item: chat("late"), action: { type: "snooze", until: at(120) }, scopes: ["project:p1"] });
    await r.set(alice, { item: chat("soon"), action: { type: "snooze", until: at(30) }, scopes: ["project:p1"] });
    await r.set(alice, { item: chat("other"), action: { type: "snooze", until: at(10) }, scopes: ["project:p2"] });
    const page = await r.list(alice, { shelf: "snoozed", scope: "project:p1" });
    expect(page.status === "ok" && page.states.map((s) => s.item.kind === "chat" && s.item.chatId)).toEqual(["soon", "late", "reply"]);
  });

  it("counts archived items per scope tag and totals for the owner only", async () => {
    const r = repo();
    await r.set(alice, { item: chat("a"), action: { type: "archive" }, scopes: ["project:p1", "computer:local"] });
    await r.set(alice, { item: chat("b"), action: { type: "archive" }, scopes: ["project:p1"] });
    await r.set(alice, { item: chat("c"), action: { type: "snooze", until: at(30) }, scopes: ["project:p1"] });
    await r.set(bob, { item: chat("a"), action: { type: "archive" }, scopes: ["project:p1"] });
    expect(await r.counts(alice)).toEqual({ archived: { "project:p1": 2, "computer:local": 1 }, archivedTotal: 2, snoozedTotal: 1 });
  });

  it("caps new items per owner and keeps existing items writable at the cap", async () => {
    const r = repo({ maxItems: 2 });
    await r.set(alice, { item: chat("a"), action: { type: "archive" } });
    await r.set(alice, { item: chat("b"), action: { type: "archive" } });
    expect(await r.set(alice, { item: chat("c"), action: { type: "archive" } })).toEqual({ status: "invalid" });
    expect(await r.set(alice, { item: chat("a"), action: { type: "unarchive" } })).toMatchObject({ status: "committed" });
    expect(await r.set(bob, { item: chat("c"), action: { type: "archive" } })).toMatchObject({ status: "committed" });
  });

  it("prunes undo events past the per-owner limit and past 30 days", async () => {
    expect(STUDIO_ATTENTION_EVENT_LIMIT).toBe(2000);
    const r = repo({ eventLimit: 4 });
    for (let i = 0; i < 9; i += 1) {
      await r.set(alice, { item: chat("c1"), action: { type: i % 2 === 0 ? "archive" : "unarchive" } });
    }
    await r.set(bob, { item: chat("c1"), action: { type: "archive" } });
    const count = async (owner: string) => Number((await sql<{ n: string }>`SELECT count(*) AS n FROM studio_attention_events WHERE owner = ${owner}`.execute(db.kysely)).rows[0]!.n);
    expect(await count(alice)).toBe(4);
    expect(await count(bob)).toBe(1);
    tick(31 * 24 * 60);
    await r.set(alice, { item: chat("c2"), action: { type: "archive" } });
    expect(await count(alice)).toBe(1);
    expect(await count(bob)).toBe(1);
  });

  it("serializes concurrent writers on one item: both commit in turn, none is lost", async () => {
    const committed = vi.fn();
    const r = repo({ onCommitted: committed });
    const results = await Promise.all([
      r.set(alice, { item: chat("c1"), action: { type: "archive" } }),
      r.set(alice, { item: chat("c1"), action: { type: "snooze", until: "until-reply" } }),
    ]);
    expect(results.every((result) => result.status === "committed")).toBe(true);
    const [state] = await r.get(alice, [chat("c1")]);
    expect(state?.revision).toBe(2);
    expect(committed).toHaveBeenCalledTimes(2);
  });
});

describe("studio attention operation handlers", () => {
  it("maps results to replies and storage failures to unavailable without details", async () => {
    const r = repo();
    const handlers = createStudioAttentionHandlers(r);
    const set = await handlers.set(alice, { item: chat("c1"), action: { type: "archive" } });
    expect(set).toMatchObject({ ok: true, result: { state: { archivedAt: at(0) }, eventId: expect.any(String) } });
    expect(await handlers.set(alice, { item: chat("c1"), action: { type: "snooze", until: at(-1) } })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(await handlers.undo(bob, { eventId: "00000000-0000-4000-8000-000000000000" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = createStudioAttentionHandlers({ ...r, counts: async () => { throw new Error("connection to 10.0.0.1 refused"); } });
    const failed = await broken.counts(alice, {});
    expect(failed).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(JSON.stringify(failed)).not.toContain("10.0.0.1");
    warn.mockRestore();
  });
});
