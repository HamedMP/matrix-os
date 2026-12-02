import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FACTORY_LIMITS, newFactoryId, parseFactoryRelayMessage, utf8Bytes } from "@matrix-os/contracts/factory";
import { buildStageDispatch } from "../../../../packages/gateway/src/factory/coordinator/dispatch.js";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";
import { repairIdleRun } from "../../../../packages/gateway/src/factory/coordinator/startup.js";
import { cancelActiveStage } from "../../../../packages/gateway/src/factory/coordinator/run-ops.js";
import {
  CHECKS_PASSED, IMPLEMENT_DONE, REVIEW_CLEAN, SCOPE, createEngineFixture, engineFactoryYaml, type EngineFixture,
} from "./engine-fixture.js";

const MEMBER = { actor: "user:user_member", member: true, channel: "control_tower" as const };
const MINUTE = 60_000;

let fx: EngineFixture;

async function startRun(taskId = "task_one") {
  await fx.card(taskId);
  const claim = await fx.claims.claimCard(taskId, "board");
  if (!claim.ok) throw new Error(`claim failed: ${claim.code}`);
  return claim.run;
}

async function activeStage(runId: string) {
  const stage = await fx.store.activeStageRunForRun(runId);
  if (!stage) throw new Error("no active stage");
  return stage;
}

function advance(ms: number) {
  fx.clock.now = new Date(fx.clock.now.getTime() + ms);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await fx.destroy();
});

describe("stage engine recovery (default factory)", () => {
  beforeEach(async () => {
    fx = await createEngineFixture();
    await fx.hire("emp_engineer01", "slot-eng", ["engineer"]);
    await fx.hire("emp_reviewer01", "slot-rev", ["reviewer"]);
  });
  // Fault: a crash between creating the dispatched stage run and sending it left no retry deadline, stranding the run.
  it("keeps a retry deadline on a fresh dispatch so a crash before the send is resent", async () => {
    fx.relay.reply = (_slot, message) => {
      if (message.type === "stage.dispatch") throw new Error("process stopped before the send");
      return { status: 202 };
    };
    await fx.card("task_one");
    await expect(fx.claims.claimCard("task_one", "board")).rejects.toThrow("process stopped");
    const run = (await fx.activeRun("task_one"))!;
    const stranded = await activeStage(run.id);
    expect(stranded.status).toBe("dispatched");
    expect(stranded.next_attempt_at).not.toBeNull();

    fx.relay.reply = () => ({ status: 202 });
    advance(10 * MINUTE);
    expect(await fx.engine.retryDueDispatches()).toBe(1);
    expect(fx.lastDispatch().stageRunId).toBe(stranded.id);
    expect((await fx.store.getStageRun(stranded.id))!.next_attempt_at).toBeNull();
  });
  // Fault: a queued stage handed to an employee had the same gap before its send.
  it("keeps a retry deadline when a queued stage is dispatched", async () => {
    await fx.store.setEmployeeStatus("emp_engineer01", { status: "unreachable" });
    const run = await startRun();
    expect((await activeStage(run.id)).status).toBe("queued");
    await fx.store.setEmployeeStatus("emp_engineer01", { status: "ready" });
    fx.relay.reply = (_slot, message) => {
      if (message.type === "stage.dispatch") throw new Error("process stopped before the send");
      return { status: 202 };
    };
    await expect(fx.engine.dispatchQueued()).rejects.toThrow("process stopped");
    const stage = await activeStage(run.id);
    expect(stage.status).toBe("dispatched");
    expect(stage.next_attempt_at).not.toBeNull();
  });
  // Fault: an accepted `ask` committed its seq, then failed to create the question; the resend was dropped as a duplicate.
  it("rolls an ask back when its question cannot be saved, so the resend creates it", async () => {
    const run = await startRun();
    const stage = await activeStage(run.id);
    await fx.emit(stage.id, { kind: "accepted" });
    await fx.emit(stage.id, { kind: "started", terminalRef: null });
    const spy = vi.spyOn(FactoryRepository.prototype, "createQuestion").mockRejectedValueOnce(new Error("connection reset"));
    const message = {
      type: "stage.event" as const, stageRunId: stage.id, runId: run.id, employeeId: "emp_engineer01", seq: 3, at: fx.clock.now.toISOString(),
      event: { kind: "ask" as const, questionKind: "answer" as const, prompt: "Which page?", options: [] },
    };
    const handler = (await import("../../../../packages/gateway/src/factory/coordinator/stage-events.js")).createStageEventHandler(fx.ctx, fx.engine);
    await expect(handler(message, { slot: "slot-eng" })).rejects.toThrow("connection reset");
    expect((await fx.store.getStageRun(stage.id))!.status).toBe("running");
    spy.mockRestore();

    const resent = await handler(message, { slot: "slot-eng" });
    expect(resent.status).toBe(200);
    expect(resent.body).not.toMatchObject({ result: { duplicate: true } });
    const questions = await fx.store.listQuestions(run.id, { openOnly: true });
    expect(questions).toHaveLength(1);
    expect((await fx.store.getStageRun(stage.id))!.status).toBe("waiting_human");
    expect((await fx.store.getRun(run.id))!.status).toBe("waiting_human");
  });
  // Fault: a stage reply dropped its replyTo, so an answer to a GitHub comment never went back to GitHub.
  it("passes a stage reply's replyTo to the thread port", async () => {
    const stage = await activeStage((await startRun()).id);
    await fx.emit(stage.id, { kind: "accepted" });
    await fx.emit(stage.id, { kind: "started", terminalRef: null });
    const post = vi.spyOn(fx.ctx.threads, "postFactoryMessage");
    const replyTo = newFactoryId("msg");
    await fx.emit(stage.id, { kind: "reply", body: "Fixed the login page.", replyTo });
    expect(post).toHaveBeenCalledWith(expect.any(String), "Fixed the login page.", expect.objectContaining({ replyToMessageId: replyTo }));
  });
  // Fault: an answer sent while the employee computer was unreachable was lost for good.
  it("redelivers an answer that did not reach the employee", async () => {
    const run = await startRun();
    const stage = await activeStage(run.id);
    await fx.emit(stage.id, { kind: "accepted" });
    await fx.emit(stage.id, { kind: "started", terminalRef: null });
    await fx.emit(stage.id, { kind: "ask", questionKind: "answer", prompt: "Which page?", options: [] });
    const [question] = await fx.store.listQuestions(run.id, { openOnly: true });

    fx.relay.reply = (_slot, message) => (message.type === "stage.message" ? { status: 503 } : { status: 202 });
    await fx.commands.answerQuestion(question!.id, "The login page", MEMBER);
    expect((await fx.store.getStageRun(stage.id))!.status).toBe("waiting_human");
    const firstAttempt = fx.relay.ofType("stage.message").at(-1)!;

    fx.relay.reply = () => ({ status: 202 });
    await fx.reconciler.tick();
    const delivered = fx.relay.ofType("stage.message").at(-1)!;
    expect(delivered.messages[0]!.messageId).toBe(firstAttempt.messages[0]!.messageId);
    expect(delivered.messages[0]!.body).toContain("The login page");
    expect((await fx.store.getStageRun(stage.id))!.status).toBe("running");
    expect((await fx.store.getRun(run.id))!.status).toBe("running");
  });
  // Fault: a question left open by /pause expired later and cancelled the stage /resume started.
  it("does not let a cancelled stage's question cancel the resumed stage", async () => {
    const run = await startRun();
    const stage = await activeStage(run.id);
    await fx.emit(stage.id, { kind: "accepted" });
    await fx.emit(stage.id, { kind: "started", terminalRef: null });
    await fx.emit(stage.id, { kind: "ask", questionKind: "answer", prompt: "Which page?", options: [] });
    await fx.commands.applyCommand(run.id, "pause", MEMBER);
    await fx.commands.applyCommand(run.id, "resume", MEMBER);
    const resumed = await activeStage(run.id);
    expect(resumed.id).not.toBe(stage.id);

    advance(73 * 60 * MINUTE);
    await fx.reconciler.tick();
    expect((await fx.store.getStageRun(resumed.id))!.status).not.toBe("cancelled");
    const current = (await fx.store.getRun(run.id))!;
    expect(current.status).toBe("running");
    expect(current.failure_code).toBeNull();
  });
  // Fault: 500 older assigned cards hid a newer todo card from the claim pass.
  it("lists claimable cards before applying the card cap", async () => {
    for (let index = 0; index < 501; index += 1) {
      await fx.tasks.createTask(SCOPE, {
        id: `task_done${index}`, title: `Done ${index}`, status: "done", assignee: "factory:matrix-os" as never,
        clientRequestId: `req_done${index}`, payloadHash: "a".repeat(64),
      }, "user:user_owner");
    }
    advance(MINUTE);
    await fx.card("task_new", { priority: "urgent" });
    const cards = await fx.board.listAssignedCards("proj_demo", ["factory:matrix-os"]);
    expect(cards.map((card) => card.id)).toContain("task_new");
  });
  // Fault: rework read the oldest comments page, so the latest instructions on a busy card were missing.
  it("returns the newest card comments", async () => {
    await fx.card("task_talk");
    for (let index = 1; index <= 12; index += 1) {
      advance(MINUTE);
      await fx.comments.add(SCOPE, "task_talk", "user:user_owner", `comment ${index}`);
    }
    const comments = await fx.board.recentComments("task_talk", 10);
    expect(comments.map((comment) => comment.body)).toEqual(Array.from({ length: 10 }, (_, index) => `comment ${12 - index}`));
  });
  // Fault: a PR merged during review ended the run while its employee kept working.
  it("cancels the active stage when the PR is merged or closed mid-run", async () => {
    const run = await startRun();
    const implement = await activeStage(run.id);
    await fx.emit(implement.id, { kind: "accepted" });
    await fx.emit(implement.id, { kind: "started", terminalRef: null });
    await fx.emit(implement.id, {
      kind: "pr_opened", prNumber: 42, prUrl: "https://github.com/HamedMP/matrix-os/pull/42", branch: "factory/task-one", headSha: "a".repeat(40),
    });
    await fx.emit(implement.id, { kind: "finished", result: IMPLEMENT_DONE });
    const review = await activeStage(run.id);
    expect(review.stage_kind).toBe("review");

    fx.github.prs.set(42, { state: "merged", mergedAt: fx.clock.now.toISOString(), checks: "success" });
    await fx.ship.pollAll();
    expect((await fx.store.getRun(run.id))!.status).toBe("done");
    expect((await fx.store.getStageRun(review.id))!.status).toBe("cancelled");
    expect(fx.relay.ofType("stage.cancel").map((message) => message.stageRunId)).toContain(review.id);
  });
  // Fault: resuming a run paused at its ship gate re-ran the last worker stage.
  it("restores the ship gate when a run paused there resumes", async () => {
    const run = await startRun();
    await fx.complete((await activeStage(run.id)).id, IMPLEMENT_DONE);
    await fx.complete((await activeStage(run.id)).id, REVIEW_CLEAN);
    await fx.complete((await activeStage(run.id)).id, CHECKS_PASSED);
    expect((await fx.store.getRun(run.id))!).toMatchObject({ status: "waiting_human", current_stage: "ship" });
    const dispatches = fx.relay.ofType("stage.dispatch").length;

    await fx.commands.applyCommand(run.id, "pause", MEMBER);
    await fx.commands.applyCommand(run.id, "resume", MEMBER);
    expect(fx.relay.ofType("stage.dispatch")).toHaveLength(dispatches);
    expect(await fx.store.activeStageRunForRun(run.id)).toBeUndefined();
    expect((await fx.store.getRun(run.id))!).toMatchObject({ status: "waiting_human", current_stage: "ship" });
  });

  // Fault: a crash after /resume reopened the run but before its replacement stage existed left the run stuck forever.
  it("re-runs the latest stage when a resume stopped before creating it", async () => {
    const run = await startRun();
    const stage = await activeStage(run.id);
    await fx.emit(stage.id, { kind: "accepted" });
    await fx.commands.applyCommand(run.id, "pause", MEMBER);
    vi.spyOn(fx.engine, "rerunLatest").mockRejectedValueOnce(new Error("process stopped before the stage"));
    await expect(fx.commands.applyCommand(run.id, "resume", MEMBER)).rejects.toThrow("process stopped");
    expect(await fx.store.activeStageRunForRun(run.id)).toBeUndefined();
    const dispatches = fx.relay.ofType("stage.dispatch").length;
    expect(await repairIdleRun(fx.ctx, fx.engine, (await fx.store.getRun(run.id))!)).toBe("started");
    expect(fx.relay.ofType("stage.dispatch")).toHaveLength(dispatches + 1);
    expect(fx.lastDispatch()).toMatchObject({ runId: run.id, stageId: "implement" });
    expect(await repairIdleRun(fx.ctx, fx.engine, (await fx.store.getRun(run.id))!)).toBe("none");
  });
  // Fault: a failed move to In review looked like a person's rework, so finished work was implemented again.
  it("retries a failed ship gate card move instead of reworking", async () => {
    const run = await startRun();
    await fx.complete((await activeStage(run.id)).id, IMPLEMENT_DONE);
    await fx.complete((await activeStage(run.id)).id, REVIEW_CLEAN);
    const move = fx.board.moveCard.bind(fx.board);
    const spy = vi.spyOn(fx.board, "moveCard").mockImplementation(async (taskId, rule, actor) => {
      if (rule === "ship_gate" && spy.mock.calls.filter((call) => call[1] === "ship_gate").length === 1) throw new Error("board unavailable");
      return move(taskId, rule, actor);
    });
    await fx.complete((await activeStage(run.id)).id, CHECKS_PASSED);
    expect((await fx.store.getRun(run.id))!).toMatchObject({ status: "waiting_human", current_stage: "ship" });
    expect((await fx.tasks.getTask(SCOPE, "task_one"))!.status).toBe("in_progress");
    const dispatches = fx.relay.ofType("stage.dispatch").length;
    await fx.reconciler.tick();
    expect(fx.relay.ofType("stage.dispatch")).toHaveLength(dispatches);
    expect((await fx.tasks.getTask(SCOPE, "task_one"))!.status).toBe("in_review");
    expect((await fx.store.getRun(run.id))!).toMatchObject({ status: "waiting_human", interventions: 0 });
    await fx.tasks.moveTask(SCOPE, "task_one", { status: "in_progress" }, "user:user_owner");
    await fx.reconciler.tick();
    expect(fx.relay.ofType("stage.dispatch")).toHaveLength(dispatches + 1);
  });

  // Fault: a full role, card description and thread digest together went over the 64 KiB relay limit.
  it("fits a stage dispatch with large context into the relay limit", async () => {
    const engineer = (await fx.registry.getRole("engineer"))!;
    const [front] = engineer.content.split(/\n---\n/);
    const saved = await fx.registry.saveRole("engineer", `${front}\n---\n${"Write careful code. ".repeat(1630)}\n`, { message: "Long", author: "user:user_owner" });
    expect(saved.ok).toBe(true);
    await fx.hire("emp_engineer02", "slot-eng2", ["engineer"]);
    await fx.store.setEmployeeStatus("emp_engineer01", { status: "unreachable" });
    await fx.card("task_big", { description: "Describe the login change in detail. ".repeat(600) });
    const claim = await fx.claims.claimCard("task_big", "board");
    if (!claim.ok) throw new Error(claim.code);
    const thread = (await fx.store.threadForRun(claim.run.id))!;
    for (let index = 0; index < 30; index += 1) {
      await fx.ctx.threads.postFactoryMessage(thread.id, `Note ${index}: ${"the page loads slowly on mobile. ".repeat(120)}`, { author: "factory:matrix-os", authorName: "Factory" });
    }
    const stageRun = await activeStage(claim.run.id);
    const def = (await fx.registry.getFactory("matrix-os"))!.definition;
    const message = await buildStageDispatch(fx.ctx, {
      run: (await fx.store.getRun(claim.run.id))!, stageRun, employee: (await fx.store.getEmployee(stageRun.employee_id!))!, def, stage: def.stages[0]!,
    });
    expect(message).not.toBeNull();
    expect(message!.role!.content.length).toBeGreaterThan(30_000);
    expect(utf8Bytes(JSON.stringify(message))).toBeLessThanOrEqual(FACTORY_LIMITS.relayBodyBytes);
    expect(parseFactoryRelayMessage(JSON.stringify(message)).ok).toBe(true);
    expect(message!.threadDigest).toContain("Note 29");
  });
});

describe("run budgets", () => {
  beforeEach(async () => {
    fx = await createEngineFixture({
      yaml: (template) => engineFactoryYaml(template, [["maxRunMinutes: 360", "maxRunMinutes: 30"]]),
    });
    await fx.hire("emp_engineer01", "slot-eng", ["engineer"]);
    await fx.hire("emp_reviewer01", "slot-rev", ["reviewer"]);
  });

  // Fault: hours waiting on a PR-limits approval (after its stage ended) were credited back as working time.
  it("does not credit approval waits that fall outside a stage's working time", async () => {
    const run = await startRun();
    const implement = await activeStage(run.id);
    await fx.emit(implement.id, { kind: "accepted" });
    await fx.emit(implement.id, { kind: "started", terminalRef: null });
    advance(20 * MINUTE);
    await fx.emit(implement.id, { kind: "finished", result: { ...IMPLEMENT_DONE, prBlocked: "pr_limits_exceeded", branch: "factory/task-one" } });
    expect((await fx.store.listQuestions(run.id, { openOnly: true })).map((question) => question.kind)).toEqual(["approve"]);

    advance(120 * MINUTE);
    await fx.commands.applyCommand(run.id, "approve", MEMBER);
    const again = await activeStage(run.id);
    await fx.emit(again.id, { kind: "accepted" });
    await fx.emit(again.id, { kind: "started", terminalRef: null });
    advance(15 * MINUTE);

    expect(await fx.engine.checkBudgets(run.id)).toBe(true);
    expect((await fx.store.getRun(run.id))!).toMatchObject({ status: "failed", failure_code: "budget_exceeded" });
  });
});

describe("stage engine recovery (round 3)", () => {
  beforeEach(async () => {
    fx = await createEngineFixture({ yaml: (template) => engineFactoryYaml(template, [["maxTimes: 2", "maxTimes: 1"]]) });
    await fx.hire("emp_engineer01", "slot-eng", ["engineer"]);
    await fx.hire("emp_reviewer01", "slot-rev", ["reviewer"]);
  });

  async function finish(stageRunId: string, result: unknown) {
    await fx.emit(stageRunId, { kind: "accepted" });
    await fx.emit(stageRunId, { kind: "started", terminalRef: null });
    await fx.emit(stageRunId, { kind: "finished", result });
  }

  // Fault: a 4096-character answer in a multi-byte script passed the relay's byte limit and was refused.
  it("keeps a long multi-byte answer within the relay message limit", async () => {
    const run = await startRun();
    const stage = await activeStage(run.id);
    await fx.emit(stage.id, { kind: "accepted" });
    await fx.emit(stage.id, { kind: "started", terminalRef: null });
    await fx.emit(stage.id, { kind: "ask", questionKind: "answer", prompt: "Which page?", options: [] });
    const [question] = await fx.store.listQuestions(run.id, { openOnly: true });
    await fx.commands.answerQuestion(question!.id, "登".repeat(3000), MEMBER);
    const sent = fx.relay.ofType("stage.message").at(-1)!;
    expect(utf8Bytes(sent.messages[0]!.body)).toBeLessThanOrEqual(FACTORY_LIMITS.messageBytes);
    expect(() => parseFactoryRelayMessage(sent)).not.toThrow();
  });

  // Fault: a PR-limits approval saved just before a crash left the run waiting forever.
  it("acts on a saved PR-limits approval that was never applied", async () => {
    const run = await startRun();
    const implement = await activeStage(run.id);
    await finish(implement.id, { ...IMPLEMENT_DONE, prBlocked: "pr_limits_exceeded", branch: "factory/task-one" });
    const [question] = await fx.store.listQuestions(run.id, { openOnly: true });
    // The coordinator stopped after saving the answer, before delivering it.
    await fx.store.answerQuestion(question!.id, { answer: "approved", via: "control_tower", by: "user:user_member" });
    expect((await fx.store.getRun(run.id))!.status).toBe("waiting_human");

    await fx.reconciler.tick();
    const again = await activeStage(run.id);
    expect(again).toMatchObject({ stage_kind: "implement" });
    expect(again.id).not.toBe(implement.id);
    expect((await fx.store.getRun(run.id))!.status).toBe("running");
  });

  // Fault: a crash after recording a checks failure made the replay count it twice and skip the automatic fix.
  it("does not count a replayed checks failure twice", async () => {
    const run = await startRun();
    const implement = await activeStage(run.id);
    await fx.emit(implement.id, {
      kind: "pr_opened", prNumber: 42, prUrl: "https://github.com/HamedMP/matrix-os/pull/42", branch: "factory/task-one", headSha: "a".repeat(40),
    });
    await finish(implement.id, IMPLEMENT_DONE);
    await finish((await activeStage(run.id)).id, REVIEW_CLEAN);
    const checks = await activeStage(run.id);
    expect(checks.stage_kind).toBe("checks");
    const goTo = vi.spyOn(fx.engine, "goTo").mockRejectedValueOnce(new Error("coordinator stopped"));
    await finish(checks.id, { passed: false, exitCode: 1, outputTail: "FAIL" }).catch((error: unknown) => expect(error).toMatchObject({ message: "coordinator stopped" }));
    expect(await fx.store.activeStageRunForRun(run.id)).toBeUndefined();
    goTo.mockRestore();

    await repairIdleRun(fx.ctx, fx.engine, (await fx.store.getRun(run.id))!);
    expect((await fx.store.getRun(run.id))!.status).toBe("running");
    expect((await activeStage(run.id)).stage_kind).toBe("implement");
    expect((await fx.store.listRunEvents(run.id)).filter((event) => event.type === "checks.failed")).toHaveLength(1);
  });

  async function askedStage() {
    const run = await startRun();
    const stage = await activeStage(run.id);
    await fx.emit(stage.id, { kind: "accepted" });
    await fx.emit(stage.id, { kind: "started", terminalRef: null });
    await fx.emit(stage.id, { kind: "ask", questionKind: "answer", prompt: "Which page?", options: [] });
    const [question] = await fx.store.listQuestions(run.id, { openOnly: true });
    return { run, stage, question: question! };
  }

  function failUpdateRunOnce(when: (patch: Record<string, unknown>) => boolean) {
    const original = FactoryRepository.prototype.updateRun;
    let failed = false;
    return vi.spyOn(FactoryRepository.prototype, "updateRun").mockImplementation(function (this: FactoryRepository, ...args) {
      if (failed || !when(args[2] as Record<string, unknown>)) return original.apply(this, args);
      failed = true;
      return Promise.reject(new Error("coordinator stopped"));
    });
  }

  // Fault: a crash between resuming the stage and resuming the run left the run waiting with a running stage, never redelivered.
  it("resumes the stage and the run together when an answer is delivered", async () => {
    const { run, stage, question } = await askedStage();
    const spy = failUpdateRunOnce((patch) => patch.status === "running");
    await expect(fx.commands.answerQuestion(question.id, "The login page", MEMBER)).rejects.toThrow("coordinator stopped");
    spy.mockRestore();
    expect((await fx.store.getStageRun(stage.id))!.status).toBe("waiting_human");
    await fx.reconciler.tick();
    expect((await fx.store.getStageRun(stage.id))!.status).toBe("running");
    expect((await fx.store.getRun(run.id))!.status).toBe("running");
  });

  // Fault: an answer was saved but its intervention was never counted when the second write failed.
  it("saves an answer and counts its intervention together", async () => {
    const { run, question } = await askedStage();
    const spy = failUpdateRunOnce((patch) => patch.interventionsDelta === 1);
    await expect(fx.commands.answerQuestion(question.id, "The login page", MEMBER)).rejects.toThrow("coordinator stopped");
    spy.mockRestore();
    expect((await fx.store.getQuestion(question.id))!.status).toBe("open");
    expect(Number((await fx.store.getRun(run.id))!.interventions)).toBe(0);
  });

  // Fault: a stage was cancelled but a failure before closing its questions left them open for the next stage.
  it("cancels a stage and closes its questions together", async () => {
    const { run, stage, question } = await askedStage();
    const spy = vi.spyOn(FactoryRepository.prototype, "cancelOpenQuestions").mockRejectedValueOnce(new Error("connection reset"));
    await expect(cancelActiveStage(fx.ctx, (await fx.store.getRun(run.id))!, "cancelled")).rejects.toThrow("connection reset");
    spy.mockRestore();
    expect((await fx.store.getStageRun(stage.id))!.status).toBe("waiting_human");
    expect((await fx.store.getQuestion(question.id))!.status).toBe("open");
  });
  // Fault: a PR-limits approval answered between the runner's `ask` and its `finished` was refused (409) and failed the finished stage.
  it("keeps a PR-limits approval answered before the stage finished and applies it once the stage finishes", async () => {
    const run = await startRun();
    const implement = await activeStage(run.id);
    await fx.emit(implement.id, { kind: "accepted" });
    await fx.emit(implement.id, { kind: "started", terminalRef: null });
    await fx.emit(implement.id, { kind: "ask", questionKind: "approve", prompt: "Over the PR limits. Approve?", options: ["Approve", "Make it smaller"] });
    const [question] = await fx.store.listQuestions(run.id, { openOnly: true });
    fx.relay.reply = (_slot, message) => (message.type === "stage.message" ? { status: 409 } : { status: 202 });
    await fx.commands.answerQuestion(question!.id, "approve", MEMBER);
    expect((await fx.store.getStageRun(implement.id))!.status).toBe("waiting_human");
    await fx.reconciler.tick();
    expect((await fx.store.getStageRun(implement.id))!.status).toBe("waiting_human");

    fx.relay.reply = () => ({ status: 202 });
    await fx.emit(implement.id, { kind: "finished", result: { ...IMPLEMENT_DONE, prBlocked: "pr_limits_exceeded", branch: "factory/task-one" } });
    const again = await activeStage(run.id);
    expect(again).toMatchObject({ stage_kind: "implement", attempt: 1 });
    expect(again.id).not.toBe(implement.id);
    expect(fx.lastDispatch().prior).toMatchObject({ prLimitsApproved: true });
  });

  // Fault: a runner that really lost the stage still fails it once the answer's grace has passed, so the run is not stuck.
  it("fails a stage whose runner keeps refusing its answer after the grace", async () => {
    const run = await startRun();
    const stage = await activeStage(run.id);
    await fx.emit(stage.id, { kind: "accepted" });
    await fx.emit(stage.id, { kind: "started", terminalRef: null });
    await fx.emit(stage.id, { kind: "ask", questionKind: "answer", prompt: "Which page?", options: [] });
    const [question] = await fx.store.listQuestions(run.id, { openOnly: true });
    fx.relay.reply = (_slot, message) => (message.type === "stage.message" ? { status: 409 } : { status: 202 });
    await fx.commands.answerQuestion(question!.id, "The login page", MEMBER);
    expect((await fx.store.getStageRun(stage.id))!.status).toBe("waiting_human");
    advance(10 * MINUTE);
    await fx.reconciler.tick();
    expect((await fx.store.getStageRun(stage.id))!).toMatchObject({ status: "failed", failure_code: "dispatch_unreachable" });
  });

  // Fault: once the run's event log reached its cap, checks failures stopped being recorded and onFailure looped past maxTimes.
  it("stops automatic checks fixes at maxTimes after the event log is full", async () => {
    const run = await startRun();
    await fx.emit((await activeStage(run.id)).id, {
      kind: "pr_opened", prNumber: 42, prUrl: "https://github.com/HamedMP/matrix-os/pull/42", branch: "factory/task-one", headSha: "a".repeat(40),
    });
    await finish((await activeStage(run.id)).id, IMPLEMENT_DONE);
    await finish((await activeStage(run.id)).id, REVIEW_CLEAN);
    for (let i = 0; i < FACTORY_LIMITS.eventsPerRun; i += 1) await fx.store.appendRunEvent(run.id, { type: "stage.progress", data: {} });
    await finish((await activeStage(run.id)).id, { passed: false, exitCode: 1, outputTail: "FAIL" });
    expect((await activeStage(run.id)).stage_kind).toBe("implement");
    await finish((await activeStage(run.id)).id, IMPLEMENT_DONE);
    await finish((await activeStage(run.id)).id, REVIEW_CLEAN);
    await finish((await activeStage(run.id)).id, { passed: false, exitCode: 1, outputTail: "FAIL" });
    expect(await fx.store.activeStageRunForRun(run.id)).toBeUndefined();
    expect((await fx.store.getRun(run.id))!).toMatchObject({ status: "waiting_human", failure_code: "checks_failed" });
  });
});

describe("checks failure limits", () => {
  beforeEach(async () => {
    fx = await createEngineFixture({ yaml: (template) => template.replace("maxTimes: 2", "maxTimes: 1") });
    await fx.hire("emp_engineer01", "slot-eng", ["engineer"]);
    await fx.hire("emp_reviewer01", "slot-rev", ["reviewer"]);
  });

  async function toCi(runId: string) {
    await fx.complete((await activeStage(runId)).id, IMPLEMENT_DONE);
    await fx.complete((await activeStage(runId)).id, REVIEW_CLEAN);
    await fx.complete((await activeStage(runId)).id, CHECKS_PASSED);
    expect((await fx.store.getRun(runId))!.status).toBe("waiting_ci");
  }

  // Fault: CI failures were counted only in the capped event log, so after the cap CI failures looped back to implement forever.
  it("counts CI failures on the checks run so maxTimes holds after the event log is full", async () => {
    const run = await startRun();
    await fx.emit((await activeStage(run.id)).id, {
      kind: "pr_opened", prNumber: 42, prUrl: "https://github.com/HamedMP/matrix-os/pull/42", branch: "factory/task-one", headSha: "a".repeat(40),
    });
    await toCi(run.id);
    for (let i = 0; i < FACTORY_LIMITS.eventsPerRun; i += 1) await fx.store.appendRunEvent(run.id, { type: "stage.progress", data: {} });
    await fx.engine.ciFinished((await fx.store.getRun(run.id))!, false, "CI red");
    expect((await activeStage(run.id)).stage_kind).toBe("implement");
    await toCi(run.id);
    await fx.engine.ciFinished((await fx.store.getRun(run.id))!, false, "CI red again");
    expect(await fx.store.activeStageRunForRun(run.id)).toBeUndefined();
    expect((await fx.store.getRun(run.id))!).toMatchObject({ status: "waiting_human", failure_code: "checks_failed" });
  });
});

describe("dispatch inputs after the event log is full", () => {
  beforeEach(async () => {
    fx = await createEngineFixture();
    await fx.hire("emp_engineer01", "slot-eng", ["engineer"]);
    await fx.hire("emp_reviewer01", "slot-rev", ["reviewer"]);
  });
  const fill = async (runId: string) => {
    for (let i = 0; i < FACTORY_LIMITS.eventsPerRun; i += 1) await fx.store.appendRunEvent(runId, { type: "stage.progress", data: {} });
  };

  // Fault: the checks failure was read back from the capped log, so the fix went out without the failing log.
  it("sends the failing checks output to the fix", async () => {
    const run = await startRun();
    await fx.emit((await activeStage(run.id)).id, {
      kind: "pr_opened", prNumber: 42, prUrl: "https://github.com/HamedMP/matrix-os/pull/42", branch: "factory/task-one", headSha: "a".repeat(40),
    });
    await fx.complete((await activeStage(run.id)).id, IMPLEMENT_DONE);
    await fx.complete((await activeStage(run.id)).id, REVIEW_CLEAN);
    await fill(run.id);
    await fx.complete((await activeStage(run.id)).id, { passed: false, exitCode: 1, outputTail: "FAIL login.test.ts" });
    expect(fx.lastDispatch()).toMatchObject({ stageKind: "implement", prior: { kind: "checks_failed", source: "command", result: { outputTail: "FAIL login.test.ts" } } });
  });

  // Fault: the PR-limits approval was read back from the capped log, so the re-run asked for approval again instead of opening the PR.
  it("sends a PR-limits approval to the re-run implement", async () => {
    const run = await startRun();
    await fill(run.id);
    await fx.complete((await activeStage(run.id)).id, { ...IMPLEMENT_DONE, prBlocked: "pr_limits_exceeded", branch: "factory/task-one" });
    const [question] = await fx.store.listQuestions(run.id, { openOnly: true });
    await fx.commands.answerQuestion(question!.id, "approve", MEMBER);
    expect(fx.lastDispatch()).toMatchObject({ stageKind: "implement", prior: { kind: "pr_limits_approved", prLimitsApproved: true } });
  });

  // Fault: past the cap the run.resumed event was dropped, so a resume interrupted before its stage existed was never replayed.
  it("replays an interrupted resume after the event log is full", async () => {
    const run = await startRun();
    await fx.emit((await activeStage(run.id)).id, { kind: "accepted" });
    await fill(run.id);
    await fx.commands.applyCommand(run.id, "pause", MEMBER);
    vi.spyOn(fx.engine, "rerunLatest").mockRejectedValueOnce(new Error("process stopped before the stage"));
    await expect(fx.commands.applyCommand(run.id, "resume", MEMBER)).rejects.toThrow("process stopped");
    expect(await repairIdleRun(fx.ctx, fx.engine, (await fx.store.getRun(run.id))!)).toBe("started");
    expect(fx.lastDispatch()).toMatchObject({ runId: run.id, stageId: "implement" });
  });
});
