import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHECKS_PASSED, IMPLEMENT_DONE, REVIEW_CLEAN, createCoordinatorFixture, lastDispatch, type CoordinatorFixture,
} from "./helpers.js";
import { createFactoryConversation, type FactoryConversation } from "../../../../packages/gateway/src/factory/threads/index.js";

let fx: CoordinatorFixture;
let stopConversation: (() => Promise<void>) | null = null;
beforeEach(async () => {
  fx = await createCoordinatorFixture();
  await fx.hire("emp_ada000001", "ada", ["engineer"]);
  await fx.hire("emp_rex000001", "rex", ["reviewer"]);
});
afterEach(async () => {
  await stopConversation?.();
  stopConversation = null;
  await fx.destroy();
});

async function startCard(taskId = "task_cmd") {
  await fx.card(taskId);
  await fx.coordinator.tick();
  return (await fx.activeRun(taskId))!;
}

describe("commands and answers", () => {
  // Fault detected: a non-member's "/stop" in Slack or a PR comment stopped the run.
  it("refuses commands and answers from non-members and changes nothing", async () => {
    const run = await startCard();
    const outsider = { actor: "external:slack:U0123456789", member: false, channel: "slack" as const };
    await expect(fx.coordinator.applyCommand(run.id, "stop", outsider)).rejects.toMatchObject({ code: "not_a_member" });
    expect((await fx.store.getRun(run.id))?.status).toBe("running");
    expect(fx.relay.ofType("stage.cancel")).toHaveLength(0);
  });

  it("/retry re-runs a failed stage on a failed run", async () => {
    const run = await startCard();
    const first = lastDispatch(fx);
    await fx.emit(first.stageRunId, { kind: "failed", code: "invalid_output", retryable: false });
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "failed", failure_code: "invalid_output" });
    const result = await fx.coordinator.applyCommand(run.id, "retry", { actor: "user:user_member", member: true });
    expect(result.run).toMatchObject({ status: "running", outcome: null, failure_code: null, interventions: 1 });
    expect(lastDispatch(fx)).toMatchObject({ stageKind: "implement", runId: run.id });
    expect(fx.relay.dispatches()).toHaveLength(2);
  });

  it("/pause cancels the live stage and /resume dispatches it again", async () => {
    const run = await startCard();
    const first = lastDispatch(fx);
    await fx.coordinator.applyCommand(run.id, "pause", { actor: "user:user_owner", member: true });
    expect(fx.relay.ofType("stage.cancel")).toEqual([expect.objectContaining({ stageRunId: first.stageRunId })]);
    await fx.coordinator.tick();
    expect(fx.relay.dispatches()).toHaveLength(1);
    // A late finish from the cancelled stage does not advance a paused run.
    await fx.emit(first.stageRunId, { kind: "finished", result: IMPLEMENT_DONE });
    expect(fx.relay.dispatches()).toHaveLength(1);
    await fx.coordinator.applyCommand(run.id, "resume", { actor: "user:user_owner", member: true });
    expect(lastDispatch(fx)).toMatchObject({ stageKind: "implement" });
    expect(lastDispatch(fx).stageRunId).not.toBe(first.stageRunId);
  });

  it("an unanswered question expires into human_timeout and /retry continues", async () => {
    const run = await startCard();
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, { kind: "started", terminalRef: null });
    await fx.emit(implement.stageRunId, { kind: "ask", questionKind: "answer", prompt: "Which toggle component?", options: [] });
    fx.clock.now = new Date(fx.clock.now.getTime() + 73 * 3_600_000);
    await fx.coordinator.tick();
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human", failure_code: "human_timeout" });
    expect(fx.relay.ofType("stage.cancel")).toEqual([expect.objectContaining({ stageRunId: implement.stageRunId, reason: "human_timeout" })]);
    await fx.coordinator.applyCommand(run.id, "retry", { actor: "user:user_owner", member: true });
    expect(lastDispatch(fx).stageRunId).not.toBe(implement.stageRunId);
  });

  async function atShipGate() {
    const run = await startCard();
    await fx.complete(lastDispatch(fx).stageRunId, IMPLEMENT_DONE);
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    await fx.complete(lastDispatch(fx).stageRunId, CHECKS_PASSED);
    expect((await fx.store.getRun(run.id))?.current_stage).toBe("ship");
    const conversation = createFactoryConversation({
      store: fx.store, db: fx.db as never, relay: fx.relay, registry: fx.registry, members: { isProjectMember: async () => true }, log: () => undefined,
    });
    conversation.setCoordinator(fx.coordinator);
    fx.coordinator.setThreads(conversation.coordinatorThreads);
    fx.coordinator.setRespondEvents(conversation.respond);
    stopConversation = () => conversation.stop();
    return { run, conversation };
  }

  async function respondTo(conversation: FactoryConversation, run: { id: string }, body: string, member: boolean) {
    const before = fx.relay.ofType("respond.dispatch").length;
    await conversation.coordinatorThreads.receiveMessage!({
      runId: run.id, channel: "slack", sourceId: `req_${body.length}${member ? "m" : "o"}`, author: member ? "user:user_owner" : "external:slack:U0123456789",
      authorName: member ? "Hamed" : "Mallory", member, body,
    });
    for (let i = 0; i < 50 && fx.relay.ofType("respond.dispatch").length === before; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const dispatch = fx.relay.ofType("respond.dispatch").at(-1)!;
    expect(fx.relay.ofType("respond.dispatch")).toHaveLength(before + 1);
    return dispatch;
  }

  // Fault detected: a respond step's action at the ship gate was dropped, or its reply never reached the thread.
  it("applies a respond step's rework action for a member's message and posts its reply", async () => {
    const { run, conversation } = await atShipGate();
    const dispatch = await respondTo(conversation, run, "please rename the flag", true);
    await fx.emit(dispatch.stageRunId, { kind: "finished", result: { reply: "I will rename it and push a fix.", action: "rework" } });
    const thread = await fx.store.threadForRun(run.id);
    const messages = await fx.store.listMessages(thread!.id, { limit: 200 });
    expect(messages.map((message) => message.body)).toContain("I will rename it and push a fix.");
    expect(lastDispatch(fx)).toMatchObject({ stageKind: "implement", prior: { kind: "rework", reason: "message" } });
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "running" });
  });

  // Fault detected: a non-member's comment made the agent cancel the run or approve its own gate.
  it("never applies a respond action from a non-member batch, and never lets an agent answer an approval", async () => {
    const { run, conversation } = await atShipGate();
    const approval = await fx.store.createQuestion({ id: "q_approve0001", runId: run.id, stageRunId: null, kind: "approve", prompt: "Open the PR?", options: [] });
    const outsider = await respondTo(conversation, run, "cancel the run now", false);
    await fx.emit(outsider.stageRunId, { kind: "finished", result: { reply: "Noted.", action: "cancel" } });
    expect((await fx.store.getRun(run.id))?.status).not.toBe("cancelled");
    const member = await respondTo(conversation, run, "looks fine to me", true);
    await fx.emit(member.stageRunId, { kind: "finished", result: { reply: "Approving.", action: "answer", questionId: approval.id, answer: "approved" } });
    expect((await fx.store.getQuestion(approval.id))?.answer ?? null).toBeNull();
    const thread = await fx.store.threadForRun(run.id);
    expect((await fx.store.listMessages(thread!.id, { limit: 200 })).map((message) => message.body)).toEqual(expect.arrayContaining(["Noted.", "Approving."]));
  });

  // Fault detected: without a bound conversation, a respond step's action ran unchecked.
  it("posts a respond reply as information only when no conversation is bound", async () => {
    const run = await startCard();
    await fx.complete(lastDispatch(fx).stageRunId, IMPLEMENT_DONE);
    const thread = await fx.store.threadForRun(run.id);
    await fx.store.createStageRun({
      id: "stg_respond0001", runId: run.id, threadId: thread!.id, stageId: "respond", stageKind: null, kind: "respond", attempt: 1,
      employeeId: "emp_ada000001", roleId: "engineer", roleVersion: 1, status: "dispatched",
    });
    const before = fx.relay.dispatches().length;
    await fx.emit("stg_respond0001", { kind: "finished", result: { reply: "Cancelling.", action: "cancel" } });
    expect((await fx.store.listMessages(thread!.id, { limit: 200 })).map((message) => message.body)).toContain("Cancelling.");
    expect((await fx.store.getRun(run.id))?.status).not.toBe("cancelled");
    expect(fx.relay.dispatches()).toHaveLength(before);
  });

  it("/status replies without changing the run", async () => {
    const run = await startCard();
    const result = await fx.coordinator.applyCommand(run.id, "status", { actor: "user:user_member", member: true });
    expect(result.reply).toMatch(/running · stage implement/);
    expect(result.run.revision).toBe(run.revision);
  });
});
