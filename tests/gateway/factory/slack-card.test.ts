import { describe, expect, it } from "vitest";
import { createSlackCard } from "../../../packages/gateway/src/server/factory-channel-adapters.js";

describe("Slack mention cards", () => {
  // Fault: the card is assigned (claimable by a reconcile tick) before its Slack origin is stored, so the run posts a
  // separate Slack root and replies in the mention thread never reach it.
  it("assigns the card to the factory only after its Slack origin is stored", async () => {
    const events: string[] = [];
    let task = { id: "task_1", revision: 1, assignee: null as string | null };
    const taskPort = {
      createTask: async (_slug: string, body: { assignee?: string | null }) => {
        // The board's idempotent replay returns the stored card as it is now.
        events.push(`create:${task.assignee ?? body.assignee ?? "unassigned"}`);
        if (task.revision === 1) task = { ...task, assignee: body.assignee ?? null };
        return { task };
      },
      updateTask: async (_slug: string, _id: string, body: { baseRevision: number; assignee?: string | null }) => {
        events.push(`assign:${body.assignee}@${body.baseRevision}`);
        task = { ...task, assignee: body.assignee ?? null, revision: task.revision + 1 };
        return task;
      },
    };
    const coordinator = { startRunFromCard: async () => { events.push("claim"); return { ok: true, run: { id: "run_1" } }; } };
    const create = () => createSlackCard(taskPort as never, coordinator as never, "demo", card);
    const card = {
      factoryId: "ship", title: "Fix", description: "", retryKey: "T1:C1:1.0", createdBy: "slack:U1", source: "slack" as const,
      onCreated: () => { events.push("origin"); },
    };
    expect(await create()).toEqual({ taskId: "task_1", runId: "run_1" });
    expect(events).toEqual(["create:unassigned", "origin", "assign:factory:ship@1", "claim"]);
    // A redelivered mention replays the create, finds the card assigned and does not assign it again.
    events.length = 0;
    await create();
    expect(events).toEqual(["create:factory:ship", "origin", "claim"]);
  });
});
