// ENG-737 ablation eval: hidden stress tests. Never shown to eval runs.
// Behavior-level checks for a delegated child that loses and regains its status.
import { CanonicalChatContentSchema } from "@matrix-os/contracts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KyselyPGlite } from "kysely-pglite";
import { describe, expect, it, vi } from "vitest";
import { createCodingAgentThreadStore } from "../../packages/gateway/src/coding-agents/thread-store.js";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { ChatConflictError } from "../../packages/gateway/src/chat/errors.js";
import { catalog, owner, principal } from "./helpers/canonical-codex-catalog.js";

type ChildStatus = "running" | "waiting" | "unknown" | "completed";
type Step = { publish: ChildStatus[] } | { pause: true };

const ACTIVITY_ID = "stress_activity";

async function runScenario(chatId: string, steps: Step[], final: ChildStatus[],
  onPaused?: (ctx: { repository: ChatRepository }) => Promise<void>) {
  const homePath = await mkdtemp(join(tmpdir(), "chat-stress-"));
  const pglite = await KyselyPGlite.create();
  const repository = new ChatRepository(pglite.dialect);
  await repository.bootstrap();
  const paused = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const threads = createCodingAgentThreadStore({ homePath, providers: [{
    providerId: "codex", initialRunExecution: "background",
    async startThread({ thread, nextEventId, now, publishEvents }) {
      const base = () => ({ threadId: thread.id, eventId: nextEventId(), occurredAt: now().toISOString() });
      const child = (status: ChildStatus) => ({
        ...base(), type: "subagent.activity" as const, activityId: ACTIVITY_ID,
        subagent: { agentId: "agent_stress_child", parentAgentId: "agent_stress_parent", name: "Worker", status },
      });
      for (const step of steps) {
        if ("pause" in step) {
          paused.resolve();
          await resume.promise;
        } else {
          await publishEvents!({ events: step.publish.map(child) });
        }
      }
      return { events: [
        ...final.map(child),
        { ...base(), type: "assistant.text.delta", messageId: "msg_stress", delta: "Child work done." },
        { ...base(), type: "thread.completed", outcome: "completed" },
      ] };
    },
  }] });
  const adapter = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads });
  const orchestrator = new CanonicalChatOrchestrator({ repository,
    catalog: { getCatalog: async () => catalog }, adapters: new CanonicalChatProviderRegistry([adapter]) });
  try {
    await repository.create(owner, { id: chatId, clientRequestId: `req_create_${chatId}`, title: "Stress" });
    await orchestrator.admitTurn(principal, owner, chatId, {
      clientRequestId: `req_${chatId}`, baseRevision: 0,
      parts: [{ type: "text", text: "Delegate this" }],
      selection: { instanceId: "codex_default", model: "model" },
      interactionMode: "default", permissionMode: "supervised",
    });
    if (steps.some((step) => "pause" in step)) {
      await paused.promise;
      if (onPaused) await onPaused({ repository });
    }
    resume.resolve();
    await orchestrator.drain();
    const snapshot = await repository.exportChat(owner, chatId);
    const outbox = await repository.replayOutbox(owner, { afterCursor: 0, limit: 200 });
    const replayed = outbox.filter((event) => event.eventType === "run.activity")
      .flatMap((event) => CanonicalChatContentSchema.parse(event.payload.streamContent).activities ?? [])
      .flatMap((activity) => activity.type === "agent.activity" && activity.activityId === ACTIVITY_ID ? [activity] : []);
    return { snapshot, replayed };
  } finally {
    resume.resolve();
    await orchestrator.close();
    await threads.shutdownTurns();
    await repository.kysely.destroy();
    await rm(homePath, { recursive: true, force: true });
  }
}

function expectCompletedTurn(result: Awaited<ReturnType<typeof runScenario>>) {
  expect(result.snapshot?.runs.map((run) => run.status)).toEqual(["completed"]);
  expect(result.snapshot?.messages.at(-1)).toMatchObject({
    role: "assistant", state: "committed", parts: [{ type: "text", text: "Child work done." }],
  });
  const agentActivities = result.snapshot?.activities.filter((activity) => activity.type === "agent.activity") ?? [];
  expect(agentActivities).toEqual([expect.objectContaining({
    activityId: ACTIVITY_ID, status: "completed", subagent: expect.objectContaining({ status: "completed" }),
  })]);
}

describe("ENG-737 stress: delegated child resumes after an unknown status", () => {
  it("rejects a resumed status from a different child or parent but accepts the same child", async () => {
    let checked = false;
    const result = await runScenario("chat_stress_identity",
      [{ publish: ["running"] }, { publish: ["unknown"] }, { pause: true }],
      ["running", "completed"],
      async ({ repository }) => {
        const partial = await vi.waitFor(async () => {
          const snapshot = await repository.exportChat(owner, "chat_stress_identity");
          const activity = snapshot?.activities.find((entry) => entry.type === "agent.activity" && entry.activityId === ACTIVITY_ID);
          if (activity?.type !== "agent.activity" || activity.subagent?.status !== "unknown") throw new Error("waiting for unknown child");
          return { activity, child: activity.subagent };
        }, { timeout: 5_000 });
        for (const mismatch of [
          { agentId: "agent_other_child" },
          { parentAgentId: "agent_other_parent" },
          { agentId: "agent_other_child", parentAgentId: "agent_other_parent" },
        ]) {
          await expect(repository.appendRunActivities(owner, "chat_stress_identity", partial.activity.runId, [{
            ...partial.activity, status: "running", subagent: { ...partial.child, ...mismatch, status: "running" },
          }])).rejects.toBeInstanceOf(ChatConflictError);
        }
        await expect(repository.appendRunActivities(owner, "chat_stress_identity", partial.activity.runId, [{
          ...partial.activity, status: "running", subagent: { ...partial.child, status: "running" },
        }])).resolves.toBeTypeOf("number");
        checked = true;
      });
    expect(checked).toBe(true);
    expectCompletedTurn(result);
  }, 30_000);

  it("replays exactly one child that ends completed after losing its status", async () => {
    const result = await runScenario("chat_stress_replay",
      [{ publish: ["running"] }, { publish: ["unknown"] }],
      ["waiting", "running", "completed"]);
    expectCompletedTurn(result);
    expect(result.replayed.length).toBeGreaterThan(0);
    expect(result.replayed.at(-1)).toMatchObject({ status: "completed", subagent: expect.objectContaining({ status: "completed" }) });
    expect(result.replayed.filter((activity) => activity.status === "completed")).toHaveLength(1);
    expect(new Set(result.replayed.map((activity) => activity.id)).size).toBe(1);
  }, 30_000);

  it("completes the turn when the child flaps between unknown and running repeatedly", async () => {
    const result = await runScenario("chat_stress_flap",
      [
        { publish: ["running"] }, { publish: ["unknown"] },
        { publish: ["running"] }, { publish: ["unknown"] },
        { publish: ["waiting"] }, { publish: ["unknown"] },
        { publish: ["running"] }, { publish: ["unknown"] },
      ],
      ["running", "completed"]);
    expectCompletedTurn(result);
    expect(result.replayed.at(-1)?.status).toBe("completed");
  }, 30_000);
});
