import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FactoryError } from "@matrix-os/contracts/factory";
import { bootstrapFactoryDatabase } from "../../../../packages/gateway/src/factory/store/database.js";
import { RUN_EVENT_CEILING } from "../../../../packages/gateway/src/factory/store/runs-store.js";
import { claimInput, createFactoryStoreFixture, employeeInput, type FactoryStoreFixture } from "./helpers.js";

const code = (promise: Promise<unknown>) => promise.then(
  () => "resolved",
  (error: unknown) => (error instanceof FactoryError ? error.code : `unexpected:${String(error)}`),
);

let fx: FactoryStoreFixture;
beforeEach(async () => { fx = await createFactoryStoreFixture(); });
afterEach(async () => { await fx.destroy(); });

describe("factory store", () => {
  it("applies migrations once under concurrent bootstrap", async () => {
    const results = await Promise.all([bootstrapFactoryDatabase(fx.db), bootstrapFactoryDatabase(fx.db)]);
    expect(results.flatMap((result) => result.applied)).toEqual([]);
    const rows = await fx.db.selectFrom("factory_schema_migrations").selectAll().execute();
    expect(rows.map((row) => row.version)).toEqual([1, 2, 3, 4]);
  });

  // Fault detected: the same card started two runs (Linear delegation + comment + board sync at once).
  // A second tick that read the same card revision reaches the unique active-run index (PGlite has one
  // connection, so the two claims run back to back; on Postgres the card row lock serializes them the same way).
  it("allows one active run per card when two ticks claim the same revision", async () => {
    const card = await fx.card("task_a");
    const outcomes = [
      await code(fx.store.claimRun(claimInput(card.id, card.revision, "run_aaaaaaaa1"))),
      await code(fx.store.claimRun(claimInput(card.id, card.revision, "run_aaaaaaaa2"))),
    ];
    expect(outcomes).toEqual(["resolved", "run_already_active"]);
    expect((await fx.store.findActiveRunForTask(card.id))?.status).toBe("queued");
    const events = await fx.store.listRunEvents((await fx.store.findActiveRunForTask(card.id))!.id);
    expect(events.map((event) => event.type)).toEqual(["run.claimed"]);
  });

  it("refuses a claim on a stale card revision or an ineligible card", async () => {
    const card = await fx.card("task_b");
    expect(await code(fx.store.claimRun(claimInput(card.id, card.revision + 1, "run_bbbbbbbb1")))).toBe("revision_conflict");
    const started = await fx.card("task_c", "in_progress");
    expect(await code(fx.store.claimRun(claimInput(started.id, started.revision, "run_cccccccc1")))).toBe("card_not_eligible");
    expect(await code(fx.store.claimRun(claimInput("task_missing", 1, "run_dddddddd1")))).toBe("not_found");
  });

  it("lets a finished run's card start a new run and rolls back the claim when inside work fails", async () => {
    const card = await fx.card("task_d");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_dddddddd2"));
    await fx.store.updateRun(run.id, run.revision, { status: "done", outcome: "merged_clean", finishedAt: new Date() });
    await expect(fx.store.claimRun(claimInput(card.id, card.revision, "run_dddddddd3"), async () => { throw new Error("thread failed"); }))
      .rejects.toThrow("thread failed");
    expect(await fx.store.getRun("run_dddddddd3")).toBeUndefined();
    expect((await fx.store.claimRun(claimInput(card.id, card.revision, "run_dddddddd4"))).id).toBe("run_dddddddd4");
  });

  it("holds one active stage or respond step per employee and one active stage per run", async () => {
    await fx.store.createEmployee(employeeInput("emp_ada000001", "ada"));
    await fx.store.createEmployee(employeeInput("emp_lin000001", "lin"));
    const cardA = await fx.card("task_e");
    const cardB = await fx.card("task_f");
    const runA = await fx.store.claimRun(claimInput(cardA.id, cardA.revision, "run_eeeeeeee1"));
    const runB = await fx.store.claimRun(claimInput(cardB.id, cardB.revision, "run_ffffffff1"));
    const thread = await fx.store.createThread({ id: "thr_eeeeeeee1", kind: "run", runId: runA.id });
    const stage = (id: string, runId: string, employeeId: string) => ({
      id, runId, stageId: "implement", stageKind: "implement" as const, kind: "stage" as const, attempt: 1, employeeId, status: "dispatched" as const,
    });
    await fx.store.createStageRun(stage("stg_aaaaaaaa1", runA.id, "emp_ada000001"), { type: "stage.dispatched" });
    expect(await code(fx.store.createStageRun(stage("stg_aaaaaaaa2", runB.id, "emp_ada000001")))).toBe("employee_busy");
    expect(await code(fx.store.createStageRun({
      id: "stg_respond01", runId: runA.id, threadId: thread.id, stageId: "respond", stageKind: null, kind: "respond", attempt: 1,
      employeeId: "emp_ada000001", status: "dispatched",
    }))).toBe("employee_busy");
    expect(await code(fx.store.createStageRun(stage("stg_aaaaaaaa3", runA.id, "emp_lin000001")))).toBe("stage_already_active");
    await fx.store.updateStageRun("stg_aaaaaaaa1", ["dispatched"], { status: "finished", finishedAt: new Date() });
    expect((await fx.store.createStageRun(stage("stg_aaaaaaaa4", runB.id, "emp_ada000001"))).status).toBe("dispatched");
    expect(await code(fx.store.updateStageRun("stg_aaaaaaaa1", ["dispatched"], { status: "failed" }))).toBe("revision_conflict");
  });

  it("applies runner events once and in order", async () => {
    await fx.store.createEmployee(employeeInput("emp_ada000002", "ada"));
    const card = await fx.card("task_g");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_gggggggg1"));
    await fx.store.createStageRun({ id: "stg_gggggggg1", runId: run.id, stageId: "implement", stageKind: "implement", kind: "stage", attempt: 1, employeeId: "emp_ada000002", status: "dispatched" });
    expect((await fx.store.applyStageEvent("stg_gggggggg1", 1, { status: "accepted" }, { type: "stage.accepted" })).applied).toBe(true);
    expect(await fx.store.applyStageEvent("stg_gggggggg1", 1, { status: "accepted" })).toMatchObject({ applied: false, reason: "duplicate" });
    expect(await fx.store.applyStageEvent("stg_gggggggg1", 3, { status: "running" })).toMatchObject({ applied: false, reason: "gap", lastEventSeq: 1 });
    expect((await fx.store.applyStageEvent("stg_gggggggg1", 2, { status: "running" })).applied).toBe(true);
    await fx.store.addStageUsage("stg_gggggggg1", { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5, costBasis: "api_equivalent" });
    await fx.store.addStageUsage("stg_gggggggg1", { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.1, costBasis: "metered" });
    const after = await fx.store.getRun(run.id);
    expect({ tokens: Number(after!.input_tokens), basis: after!.cost_basis }).toEqual({ tokens: 11, basis: "unknown" });
  });

  // Fault: control events (stage lifecycle, run.resumed, ship.card_moved) were dropped with display events once the log was full.
  it("caps display events at 1000 with one truncated marker and keeps control events", async () => {
    const card = await fx.card("task_h");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_hhhhhhhh1"));
    for (let i = 0; i < 1005; i++) await fx.store.appendRunEvent(run.id, { type: "stage.progress", data: { i } });
    const events = await fx.store.listRunEvents(run.id);
    expect(events).toHaveLength(1000);
    expect(events.filter((event) => event.type === "truncated").map((event) => event.seq)).toEqual([1000]);
    expect(await fx.store.appendRunEvent(run.id, { type: "stage.reply" })).toBeNull();
    expect(await fx.store.appendRunEvent(run.id, { type: "stage.finished" })).toBe(1001);
    expect(await fx.store.appendRunEvent(run.id, { type: "ship.card_moved" })).toBe(1002);
    expect((await fx.store.listControlEvents(run.id)).map((event) => event.type)).toEqual(["run.claimed", "stage.finished", "ship.card_moved"]);
    await fx.db.updateTable("factory_runs").set({ event_seq: RUN_EVENT_CEILING }).where("id", "=", run.id).execute();
    expect(await fx.store.appendRunEvent(run.id, { type: "run.resumed" })).toBeNull();
  }, 60_000);

  it("bounds oversize event data instead of failing the state change", async () => {
    const card = await fx.card("task_i");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_iiiiiiii1"));
    await fx.store.updateRun(run.id, run.revision, { status: "running" }, { type: "stage.progress", data: { blob: "x".repeat(10_000) } });
    const events = await fx.store.listRunEvents(run.id);
    expect(events[1]!.data).toEqual({ truncated: true });
    // Fault detected: jsonb::text adds spaces, so data within the 8192-byte limit failed the database check.
    await fx.store.appendRunEvent(run.id, { type: "stage.progress", data: { a: "x".repeat(8184) } });
    expect((await fx.store.listRunEvents(run.id)).at(-1)!.data).toEqual({ a: "x".repeat(8184) });
  });

  it("dedupes messages on channel and source id and numbers them per thread", async () => {
    const card = await fx.card("task_j");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_jjjjjjjj1"));
    const thread = await fx.store.createThread({ id: "thr_jjjjjjjj1", kind: "run", runId: run.id, chatId: "chat_abc" });
    expect((await fx.store.createThread({ id: "thr_jjjjjjjj2", kind: "run", runId: run.id })).id).toBe(thread.id);
    const message = (id: string, sourceId: string) => ({
      id, threadId: thread.id, author: "user:user_owner", member: true, channel: "slack" as const, sourceId, body: "use the toggle", agentDelivery: "pending" as const,
    });
    const first = await fx.store.appendMessage(message("msg_jjjjjjjj1", "1712345678.000100"));
    const again = await fx.store.appendMessage(message("msg_jjjjjjjj2", "1712345678.000100"));
    const second = await fx.store.appendMessage(message("msg_jjjjjjjj3", "1712345678.000200"));
    expect([first.duplicate, again.duplicate, again.message.id, second.message.seq]).toEqual([false, true, "msg_jjjjjjjj1", 2]);
    expect(await fx.store.setAgentDelivery(["msg_jjjjjjjj1", "msg_jjjjjjjj3"], ["pending"], "typed")).toHaveLength(2);
    expect(await fx.store.setAgentDelivery(["msg_jjjjjjjj1"], ["pending"], "typed")).toEqual([]);
    await fx.store.enqueueDelivery("msg_jjjjjjjj1", "linear");
    await fx.store.finishDelivery("msg_jjjjjjjj1", "linear", { state: "delivered", externalId: "act_1" });
    expect((await fx.store.getMessage("msg_jjjjjjjj1"))!.deliveries).toEqual({ linear: "delivered" });
  });

  // Fault detected: a redelivery that raced past the first lookup hit the unique constraint, which aborts
  // the caller's transaction, so the duplicate could not be returned and the whole transaction failed.
  it("returns a raced duplicate message inside a caller transaction without aborting it", async () => {
    const card = await fx.card("task_r");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_rrrrrrrr1"));
    const thread = await fx.store.createThread({ id: "thr_rrrrrrrr1", kind: "run", runId: run.id });
    const message = (id: string) => ({
      id, threadId: thread.id, author: "user:user_owner", member: true, channel: "slack" as const, sourceId: "1712345678.000900", body: "hi",
    });
    await fx.store.appendMessage(message("msg_rrrrrrrr1"));
    const result = await fx.store.transaction(async (store) => {
      // Simulate the race: the pre-check ran before the other delivery committed.
      store.findMessageBySource = async () => undefined;
      const raced = await store.appendMessage(message("msg_rrrrrrrr2"));
      const next = await store.appendMessage({ ...message("msg_rrrrrrrr3"), sourceId: "1712345678.001000" });
      return { raced, next };
    });
    expect([result.raced.duplicate, result.raced.message.id, result.next.duplicate, result.next.message.seq]).toEqual([true, "msg_rrrrrrrr1", false, 2]);
  });

  it("lets the first answer win", async () => {
    const card = await fx.card("task_k");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_kkkkkkkk1"));
    await fx.store.createQuestion({ id: "q_kkkkkkkk1", runId: run.id, kind: "approve", prompt: "Ready to merge?" });
    const [a, b] = await Promise.all([
      fx.store.answerQuestion("q_kkkkkkkk1", { answer: "yes", via: "slack", by: "user:nima" }),
      fx.store.answerQuestion("q_kkkkkkkk1", { answer: "no", via: "linear", by: "user:hamed" }),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(a.ok ? b : a).toMatchObject({ ok: false, code: "already_answered" });
  });

  it("refuses stale revisions", async () => {
    const card = await fx.card("task_l");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_llllllll1"));
    await fx.store.updateRun(run.id, run.revision, { status: "running" });
    expect(await code(fx.store.updateRun(run.id, run.revision, { status: "paused" }))).toBe("revision_conflict");
    const employee = await fx.store.createEmployee(employeeInput("emp_rex000001", "rex"));
    await fx.store.pinEmployeeRole(employee.id, employee.revision, "reviewer", 2);
    expect(await code(fx.store.pinEmployeeRole(employee.id, employee.revision, "reviewer", 3))).toBe("revision_conflict");
    expect(await code(fx.store.createEmployee(employeeInput("emp_rex000002", "rex")))).toBe("employee_busy");
  });

  it("groups writes in one transaction", async () => {
    const card = await fx.card("task_m");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_mmmmmmmm1"));
    await expect(fx.store.transaction(async (store) => {
      await store.updateRun(run.id, run.revision, { status: "running" });
      throw new Error("abort");
    })).rejects.toThrow("abort");
    expect((await fx.store.getRun(run.id))!.status).toBe("queued");
  });

  // Fault detected: evicting queued progress events left seq gaps, so the coordinator refused every later event.
  it("drops new progress events past 1000 outbox rows without a seq gap and keeps terminal events", async () => {
    await fx.store.inboxInsert("stg_outbox001", "stage", { type: "stage.dispatch" });
    const append = (eventKind: string) => fx.store.transaction(async (store) => store.outboxAppend({ stageRunId: "stg_outbox001", seq: await store.nextEventSeq("stg_outbox001"), eventKind, message: {} }));
    await append("accepted");
    for (let i = 0; i < 999; i++) await append("progress");
    expect(await append("progress")).toBeUndefined();
    await append("finished");
    const rows = await fx.db.selectFrom("factory_outbox").select(["seq", "event_kind"]).orderBy("id").execute();
    expect([rows.length, rows.every((row, index) => row.seq === index + 1), rows.at(-1)!.event_kind]).toEqual([1001, true, "finished"]);
  }, 60_000);

  // Fault detected: retirement and assignment did not share a check, so a retired employee could receive a stage.
  it("never gives a stage to a retired employee", async () => {
    const employee = await fx.store.createEmployee(employeeInput("emp_old000001", "old"));
    await fx.store.retireEmployee(employee.id, employee.revision);
    const card = await fx.card("task_n");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, "run_nnnnnnnn1"));
    expect(await code(fx.store.createStageRun({ id: "stg_nnnnnnnn1", runId: run.id, stageId: "implement", stageKind: "implement", kind: "stage", attempt: 1, employeeId: employee.id, status: "dispatched" }))).toBe("employee_busy");
  });

  it("keeps the runner inbox idempotent", async () => {
    expect((await fx.store.inboxInsert("stg_inbox0001", "stage", { a: 1 })).fresh).toBe(true);
    const again = await fx.store.inboxInsert("stg_inbox0001", "stage", { a: 2 });
    expect([again.fresh, again.row.message]).toEqual([false, { a: 1 }]);
    expect([await fx.store.nextEventSeq("stg_inbox0001"), await fx.store.nextEventSeq("stg_inbox0001")]).toEqual([1, 2]);
  });
});
