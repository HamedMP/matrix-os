import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newFactoryId } from "@matrix-os/contracts/factory";
import { SCOPE, createEngineFixture, type EngineFixture } from "./engine-fixture.js";

let fx: EngineFixture;

async function startRun(taskId: string) {
  await fx.card(taskId);
  const claim = await fx.claims.claimCard(taskId, "board");
  if (!claim.ok) throw new Error(`claim failed: ${claim.code}`);
  const stage = await fx.store.activeStageRunForRun(claim.run.id);
  if (!stage) throw new Error("no active stage");
  return { run: claim.run, stage };
}

async function typedMessage(threadId: string) {
  const id = newFactoryId("msg");
  await fx.store.appendMessage({
    id, threadId, author: "user:user_member", authorName: "Member", member: true, channel: "control_tower",
    sourceId: `test:${id}`, body: "Please also fix the footer.", questionId: null, agentDelivery: "typed",
  });
  return id;
}

describe("coordinator stage event scope", () => {
  beforeEach(async () => {
    fx = await createEngineFixture();
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    await fx.hire("emp_lin000001", "lin", ["engineer"]);
    await fx.hire("emp_rex000001", "rex", ["reviewer"]);
  });
  afterEach(async () => { await fx.destroy(); });

  // Fault: a runner's messages_untyped requeued another conversation's delivered messages, so they ran again.
  it("requeues only untyped messages from the stage's own thread", async () => {
    const one = await startRun("task_one");
    const two = await startRun("task_two");
    const ownThread = (await fx.store.threadForRun(one.run.id))!.id;
    const otherThread = (await fx.store.threadForRun(two.run.id))!.id;
    const own = await typedMessage(ownThread);
    const other = await typedMessage(otherThread);

    await fx.emit(one.stage.id, { kind: "messages_untyped", messageIds: [own, other] });

    expect((await fx.store.getMessage(own))!.agent_delivery).toBe("pending");
    expect((await fx.store.getMessage(other))!.agent_delivery).toBe("typed");
  });

  // Fault: the claim pass built its assignee filter from the capped employee list, so a newer employee's card never started.
  it("claims a card assigned to a factory employee hired after 200 others on the reconcile tick", async () => {
    for (let index = 0; index < 200; index += 1) await fx.hire(`emp_fill${String(index).padStart(4, "0")}`, `fill${index}`, []);
    await fx.hire("emp_zed000001", "zed", ["engineer"]);
    await fx.tasks.createTask(SCOPE, {
      id: "task_late", title: "Late card", description: "Make the login page faster", status: "todo",
      assignee: "employee:emp_zed000001" as never, clientRequestId: "req_task_late", payloadHash: "a".repeat(64),
    }, "user:user_owner");

    await fx.reconciler.tick();

    expect((await fx.activeRun("task_late"))?.pinned_employee_id).toBe("emp_zed000001");
  });

  // Fault: an ask whose thread post failed was committed anyway, and nothing ever posted the question to the conversation.
  it("reposts an open question whose thread post failed, once", async () => {
    const { run, stage } = await startRun("task_ask");
    await fx.emit(stage.id, { kind: "accepted" });
    await fx.emit(stage.id, { kind: "started", terminalRef: null });
    const post = vi.spyOn(fx.ctx.threads, "postFactoryMessage").mockRejectedValueOnce(new Error("thread store down"));
    await fx.emit(stage.id, { kind: "ask", questionKind: "answer", prompt: "Which page?", options: [] });
    const [question] = await fx.store.listQuestions(run.id, { openOnly: true });
    const thread = (await fx.store.threadForRun(run.id))!.id;
    const posted = async () => (await fx.store.listMessages(thread)).filter((message) => message.question_id === question!.id);
    expect(await posted()).toHaveLength(0);

    post.mockRestore();
    await fx.reconciler.tick();
    await fx.reconciler.tick();

    const messages = await posted();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ body: "Which page?", author: `employee:${stage.employee_id}` });
  });
});
