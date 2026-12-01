import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCoordinatorFixture, lastDispatch, type CoordinatorFixture } from "./helpers.js";
import { createFactoryConversation } from "../../../../packages/gateway/src/factory/threads/index.js";

let fx: CoordinatorFixture;
let stopConversation: (() => Promise<void>) | null = null;
beforeEach(async () => {
  fx = await createCoordinatorFixture();
  await fx.hire("emp_ada000001", "ada", ["engineer"]);
});
afterEach(async () => {
  await stopConversation?.();
  stopConversation = null;
  await fx.destroy();
});

async function startWithConversation() {
  await fx.card("task_cmd");
  await fx.coordinator.tick();
  const run = (await fx.activeRun("task_cmd"))!;
  const conversation = createFactoryConversation({
    store: fx.store, db: fx.db as never, relay: fx.relay, registry: fx.registry, members: { isProjectMember: async () => true }, log: () => undefined,
  });
  conversation.setCoordinator(fx.coordinator);
  fx.coordinator.setThreads(conversation.coordinatorThreads);
  stopConversation = () => conversation.stop();
  return { run, conversation, thread: (await fx.store.threadForRun(run.id))! };
}

describe("thread commands through the real coordinator", () => {
  // Fault detected: the coordinator's note and the thread service's reply both posted "/pause"'s confirmation, so it appeared twice.
  it("confirms a member's thread command once, as the reply to that command", async () => {
    const { conversation, thread } = await startWithConversation();
    const { messageId } = await conversation.coordinatorThreads.receiveMessage!({
      runId: thread.run_id!, channel: "slack", sourceId: "1712345678.000100", author: "user:user_owner", authorName: "Hamed", member: true, body: "/pause",
    });
    const confirmations = (await fx.store.listMessages(thread.id, { limit: 200 })).filter((message) => message.body.startsWith("Paused."));
    expect(confirmations.map((message) => message.source_id)).toEqual([`command:${messageId}`]);
  });
});

describe("messages a stage never typed", () => {
  // Fault detected: messages the runner accepted but never typed stayed "typed" after the stage ended, so no agent ever saw them.
  it("puts the reported messages back to pending for the next delivery", async () => {
    const { thread } = await startWithConversation();
    const stage = lastDispatch(fx);
    await fx.store.appendMessage({
      id: "msg_untyped0001", threadId: thread.id, author: "user:user_owner", member: true, channel: "slack", sourceId: "1712345678.000200", body: "use the toggle", agentDelivery: "typed",
    });
    await fx.emit(stage.stageRunId, { kind: "accepted" });
    await fx.emit(stage.stageRunId, { kind: "messages_untyped", messageIds: ["msg_untyped0001"] });
    expect((await fx.store.getMessage("msg_untyped0001"))?.agent_delivery).toBe("pending");
  });
});
