// Spec 2797 → Kernel generation pipeline, Failure modes, Resource limits (T057).
// Faults caught: a stopped or timed-out turn that leaves part of its draft in
// the stored view; a commit that is not a kernel revision of its turn; turns
// left `running` forever after a restart; an unbounded turn registry; and a
// per-minute limit that lets a 31st turn start.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import { Kysely } from "kysely";
import { startBlackboard } from "../../../packages/gateway/src/blackboard/startup.js";
import { ComposeTurnStore } from "../../../packages/gateway/src/blackboard/compose-store.js";
import { ComposeLimitError, ComposeTurnRegistry, COMPOSE_LIMITS } from "../../../packages/gateway/src/blackboard/compose-turns.js";
import { TurnDraft, emptyView } from "../../../packages/gateway/src/blackboard/compose-drafts.js";
import { createBlackboardTables } from "../../../packages/gateway/src/blackboard/tables.js";
import { aborted, createHarness, OWNER, PRINCIPAL, until, type Harness } from "./compose-harness.js";

const RENAME = [{ op: "replace", path: "/root/children/0/props/label", value: "Spent this month" }];

function draft(id = "view_01JF9M4TAAAAAAAA") {
  return new TurnDraft({ viewId: id, isNew: true, base: emptyView(id), baseRevision: null });
}

describe("compose turns", () => {
  let harness: Harness;
  afterEach(async () => harness?.close());

  it("commits a turn's draft as one kernel revision tagged with the turn, streaming each patch first", async () => {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    harness.setScript(async (tools, input) => {
      expect((await tools.views_patch!({ viewId: id, ops: RENAME, note: "Label" })).data.ok).toBe(true);
      const committed = await tools.views_commit!({ viewId: id, summary: "Renamed the total" });
      expect(committed.data).toEqual({ ok: true, revision: 2 });
      expect(input.prompt).toContain(id);
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Call it spent this month", model: "auto", context: { viewId: id } });
    await until(() => harness.compose.get(OWNER, turnId)?.status === "done");

    const { view, revision } = await harness.repository.getView(OWNER, id);
    expect(revision).toBe(2);
    expect(view.root.children![0]!.props!.label).toBe("Spent this month");
    const versions = await harness.repository.kysely.selectFrom("blackboard_view_version").select(["author", "turn_id", "summary"]).where("view_id", "=", id).where("revision", "=", 2).execute();
    expect(versions).toEqual([{ author: "kernel", turn_id: turnId, summary: "Renamed the total" }]);
    const types = harness.frames.map((frame) => frame.type);
    expect(types.indexOf("compose.op")).toBeLessThan(types.indexOf("compose.done"));
    expect(harness.frames.find((frame) => frame.type === "compose.done")).toMatchObject({ turnId, viewId: id, revision: 2 });
    expect((await harness.rows())[0]).toMatchObject({ id: turnId, status: "done", tokens: 15 });
  });

  it("creates a new view on commit and makes it home when the space has none", async () => {
    harness = await createHarness();
    harness.setScript(async (tools, input) => {
      const viewId = /Draft view id: (view_[0-9A-Z]+)/.exec(input.prompt)![1]!;
      await tools.views_patch!({ viewId, ops: [{ op: "replace", path: "/name", value: "Notes" }], note: "Name" });
      await tools.views_commit!({ summary: "Made a notes view" });
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Make a notes view", model: "auto", context: {} });
    await until(() => harness.compose.get(OWNER, turnId)?.status === "done");
    const { space } = await harness.repository.getOrCreateSpace(OWNER);
    expect(space.views).toHaveLength(1);
    expect(space.home).toBe(space.views[0]);
    expect((await harness.repository.getView(OWNER, space.views[0]!)).view.name).toBe("Notes");
  });

  it("leaves the view byte-identical when the owner stops a turn mid-draft", async () => {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    const before = JSON.stringify(await harness.repository.getView(OWNER, id));
    let afterStop: { isError: boolean } | undefined;
    harness.setScript(async (tools, input) => {
      await tools.views_patch!({ viewId: id, ops: RENAME, note: "Label" });
      await tools.views_patch!({ viewId: id, ops: [{ op: "remove", path: "/root/children/2" }], note: "Drop table" });
      await aborted(input.signal);
      afterStop = await tools.views_commit!({ viewId: id, summary: "Too late" });
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Tidy this", model: "auto", context: { viewId: id } });
    await until(() => harness.frames.filter((frame) => frame.type === "compose.op").length === 2);
    expect(JSON.stringify(await harness.repository.getView(OWNER, id))).toBe(before);

    expect(harness.compose.stop(OWNER, turnId)).toBe(true);
    await until(() => afterStop !== undefined);
    expect(afterStop!.isError).toBe(true);
    expect(JSON.stringify(await harness.repository.getView(OWNER, id))).toBe(before);
    expect(harness.compose.get(OWNER, turnId)).toMatchObject({ status: "stopped", error: { code: "stopped" } });
    expect(harness.frames.at(-1)).toMatchObject({ type: "compose.failed", turnId, code: "stopped" });
    await until(async () => (await harness.rows())[0]?.status === "stopped");
  });

  it("discards the draft when the turn runs past its time limit", async () => {
    harness = await createHarness({ limits: { turnMs: 60 } });
    const { id } = await harness.createMoney();
    const before = JSON.stringify(await harness.repository.getView(OWNER, id));
    harness.setScript(async (tools, input) => {
      await tools.views_patch!({ viewId: id, ops: RENAME, note: "Label" });
      await aborted(input.signal);
    });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Rename", model: "auto", context: { viewId: id } });
    await until(() => harness.compose.get(OWNER, turnId)?.status === "failed");
    expect(harness.compose.get(OWNER, turnId)!.error).toEqual({ code: "timeout", message: "Matrix took too long. Your view is unchanged." });
    expect(harness.runs[0]!.signal.aborted).toBe(true);
    expect(JSON.stringify(await harness.repository.getView(OWNER, id))).toBe(before);
  });

  it("fails a turn that ends with an unsaved draft, and keeps a reply-only turn as done", async () => {
    harness = await createHarness();
    const { id } = await harness.createMoney();
    harness.setScript(async (tools) => {
      await tools.views_patch!({ viewId: id, ops: RENAME, note: "Label" });
    });
    const first = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Rename", model: "auto", context: { viewId: id } });
    await until(() => harness.compose.get(OWNER, first.turnId)?.status === "failed");
    expect(harness.compose.get(OWNER, first.turnId)!.error!.code).toBe("incomplete");

    harness.setScript(async () => "You spent the most on groceries.");
    const second = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Where did my money go?", model: "auto", context: { viewId: id } });
    await until(() => harness.compose.get(OWNER, second.turnId)?.status === "done");
    expect(harness.compose.get(OWNER, second.turnId)).toMatchObject({ revision: null, reply: "You spent the most on groceries." });
    expect((await harness.repository.getView(OWNER, id)).revision).toBe(1);
  });

  it("marks turns a previous process left running or waiting as failed at startup", async () => {
    const pglite = await KyselyPGlite.create();
    const kysely = new Kysely<any>({ dialect: pglite.dialect });
    await createBlackboardTables(kysely);
    const store = new ComposeTurnStore(kysely);
    await store.insert({ id: "turn_aaaaaaaaaaaa", ownerId: OWNER, viewId: null, prompt: "x", model: "m" });
    await store.insert({ id: "turn_bbbbbbbbbbbb", ownerId: OWNER, viewId: null, prompt: "y", model: "m" });
    await store.finish("turn_bbbbbbbbbbbb", { status: "waiting" });
    await store.insert({ id: "turn_cccccccccccc", ownerId: OWNER, viewId: null, prompt: "z", model: "m" });
    await store.finish("turn_cccccccccccc", { status: "done" });

    const log = { warn: vi.fn(), error: vi.fn() };
    const handle = await startBlackboard({
      app: new Hono(), upgradeWebSocket: (() => async () => new Response(null)) as never, kysely, homePath: "/nonexistent",
      ownerId: undefined, getUserId: () => OWNER, env: {}, log,
    });
    const rows = await kysely.selectFrom("blackboard_compose_turn").select(["id", "status", "error_code"]).orderBy("id").execute();
    expect(rows).toEqual([
      { id: "turn_aaaaaaaaaaaa", status: "failed", error_code: "restarted" },
      { id: "turn_bbbbbbbbbbbb", status: "failed", error_code: "restarted" },
      { id: "turn_cccccccccccc", status: "done", error_code: null },
    ]);
    expect(log.warn).toHaveBeenCalledWith("[blackboard] marked interrupted compose turns failed", { count: "2" });
    await handle?.close();
    await kysely.destroy();
  });
});

describe("compose turn registry", () => {
  it("caps the registry, evicting finished turns but never a running one", () => {
    const registry = new ComposeTurnRegistry({ ...COMPOSE_LIMITS, maxTurns: 3, perOwner: 10 });
    const turns = [1, 2, 3].map((index) => registry.admit({ ownerId: OWNER, viewId: `view_0000000${index}`, text: "x", draft: draft() }));
    expect(() => registry.admit({ ownerId: OWNER, viewId: "view_00000004", text: "x", draft: draft() })).toThrow(ComposeLimitError);
    registry.end(turns[0]!, "done");
    registry.admit({ ownerId: OWNER, viewId: "view_00000004", text: "x", draft: draft() });
    expect(registry.size).toBe(3);
    expect(registry.get(OWNER, turns[0]!.id)).toBeNull();
    expect(registry.get(OWNER, turns[1]!.id)!.state).toBe("running");
  });

  it("sweeps finished turns and expired waits after 10 minutes", () => {
    let now = 1_000_000;
    const registry = new ComposeTurnRegistry(COMPOSE_LIMITS, () => now);
    const done = registry.admit({ ownerId: OWNER, viewId: "view_00000001", text: "x", draft: draft() });
    const waiting = registry.admit({ ownerId: OWNER, viewId: "view_00000002", text: "x", draft: draft() });
    const running = registry.admit({ ownerId: OWNER, viewId: "view_00000003", text: "x", draft: draft() });
    registry.end(done, "done");
    registry.end(waiting, "waiting");
    now += COMPOSE_LIMITS.keepMs - 1;
    expect(registry.sweep()).toEqual([]);
    now += 2;
    expect(registry.sweep()).toEqual([waiting]);
    expect(registry.get(OWNER, done.id)).toBeNull();
    expect(registry.get(OWNER, running.id)).toBe(running);
  });

  it("allows 30 turn starts a minute per owner, then refuses until the window passes", () => {
    let now = 5_000_000;
    const registry = new ComposeTurnRegistry(COMPOSE_LIMITS, () => now);
    for (let index = 0; index < 30; index += 1) {
      registry.end(registry.admit({ ownerId: OWNER, viewId: `view_${String(index).padStart(8, "0")}`, text: "x", draft: draft() }), "done");
    }
    expect(() => registry.admit({ ownerId: OWNER, viewId: "view_99999999", text: "x", draft: draft() })).toThrow(expect.objectContaining({ code: "rate_limited" }));
    expect(() => registry.admit({ ownerId: "user_b", viewId: "view_99999999", text: "x", draft: draft() })).not.toThrow();
    now += 60_000;
    expect(() => registry.admit({ ownerId: OWNER, viewId: "view_99999999", text: "x", draft: draft() })).not.toThrow();
  });
});
