import { afterEach, describe, expect, it, vi } from "vitest";
import { newFactoryId } from "@matrix-os/contracts/factory";
import { createFactoryConversation, type FactoryConversation } from "../../../../packages/gateway/src/factory/threads/index.js";
import { claimInput, createFactoryStoreFixture, employeeInput, type FactoryStoreFixture } from "../store/helpers.js";
import { fakeCoordinator, recordingRelay } from "./helpers.js";

const registry = {
  getFactory: async () => ({ id: "matrix-os", version: 1, content: "", definition: { repo: "HamedMP/matrix-os", stages: [{ id: "ship" }] } }),
  getRole: async () => ({ id: "engineer", version: 1, content: "---\nschema: matrix.role/v1\n---\nBuild it.", role: { harness: "claude", model: "default" } }),
} as never;

describe("factory conversation wiring", () => {
  let fx: FactoryStoreFixture;
  let conversation: FactoryConversation;
  afterEach(async () => {
    await conversation?.stop();
    await fx?.destroy();
  });

  it("binds the coordinator late, exposes the coordinator port and a github.event deliver handler", async () => {
    fx = await createFactoryStoreFixture();
    const relay = recordingRelay();
    const coordinator = { ...fakeCoordinator(), noteIntervention: vi.fn(async () => undefined), onPrEvent: vi.fn(async () => undefined) };
    conversation = createFactoryConversation({
      store: fx.store, db: fx.db, relay, registry, members: { isProjectMember: async () => true },
      github: { tokens: { token: async () => "tok" }, appLogins: ["matrix-factory[bot]"], fetchImpl: (async () => new Response("{}", { status: 201 })) as never },
      log: () => undefined,
    });
    conversation.setCoordinator(coordinator);

    const card = await fx.card("task_card00001");
    const run = await fx.store.claimRun(claimInput(card.id, card.revision, newFactoryId("run")));
    await fx.store.createEmployee(employeeInput("emp_ada000001", "ada"));
    await fx.store.createStageRun({
      id: newFactoryId("stg"), runId: run.id, stageId: "implement", stageKind: "implement", kind: "stage", attempt: 1, employeeId: "emp_ada000001", status: "dispatched",
    });
    const { threadId } = await conversation.coordinatorThreads.openRunThread(run, null);

    const received = await conversation.coordinatorThreads.receiveMessage!({
      runId: run.id, channel: "control_tower", sourceId: "req_wire0001", author: "user:hamed", authorName: "Hamed", member: true, body: "/pause",
    });
    expect(received.duplicate).toBe(false);
    expect(coordinator.applyCommand).toHaveBeenCalledWith(run.id, "pause", expect.anything(), undefined);
    await expect(conversation.coordinatorThreads.receiveMessage!({
      runId: "run_missing0001", channel: "control_tower", sourceId: "req_wire0002", author: "user:hamed", member: true, body: "hi",
    })).rejects.toMatchObject({ code: "not_found" });

    const handler = conversation.deliverHandlers["github.event"]!;
    expect(await handler({
      type: "github.event", deliveryId: "d1", event: "pull_request", repo: "HamedMP/matrix-os", receivedAt: "2026-11-29T10:00:00.000Z",
      payload: { action: "closed", pull_request: { number: 42, merged: false } },
    }, { slot: "platform" })).toEqual({ status: 200, body: { ok: true } });
    expect(coordinator.onPrEvent).toHaveBeenCalledWith({ repo: "HamedMP/matrix-os", prNumber: 42, action: "closed" });

    const posted = await conversation.coordinatorThreads.postFactoryMessage(threadId, "Implement started on Ada.", { author: "factory:matrix-os" });
    await conversation.threads.idle();
    expect((await fx.store.getMessage(posted!.messageId))?.deliveries).toEqual({ control_tower: "delivered" });
  });
});
