import { expect, it } from "vitest";
import { canonicalChatToolActivities, type CanonicalChatRun, type CanonicalChatRunActivity } from "@matrix-os/contracts";

const run = { id: "run_1", status: "running", driverKind: "claude", selection: { model: "claude:opus-5" } } as unknown as CanonicalChatRun;
const progress = (toolCallId: string, sequence: number, occurredAt: string, status: "running" | "completed" | "failed") => ({
  id: `act_${toolCallId}_${sequence}`, chatId: "chat_1", runId: "run_1", sequence, occurredAt, type: "tool.progress", toolCallId, label: "Read", status,
}) as unknown as CanonicalChatRunActivity;
// A typed step is ONE stored row, updated in place: occurredAt stays its start, settledAt records when it settled.
const agent = (activityId: string, sequence: number, occurredAt: string, status: "running" | "completed", settledAt?: string) => ({
  id: `agent_${activityId}`, chatId: "chat_1", runId: "run_1", sequence, occurredAt, type: "agent.activity", activityId, kind: "command", label: "Run command", status,
  ...(settledAt ? { settledAt } : {}),
}) as unknown as CanonicalChatRunActivity;

// Fault: Figma 3b.3 tool rows show how long each step took ("0.1s", "12s"), but the projection drops the times.
it("keeps when each tool step started and, once settled, when it ended", () => {
  const activities = [
    progress("t1", 1, "2026-12-09T18:00:00.000Z", "running"),
    progress("t1", 2, "2026-12-09T18:00:00.100Z", "completed"),
    agent("a1", 3, "2026-12-09T18:00:01.000Z", "completed", "2026-12-09T18:00:13.000Z"),
    progress("t2", 5, "2026-12-09T18:00:14.000Z", "running"),
  ];
  const [read, command, live] = canonicalChatToolActivities(run, activities);
  expect([read?.startedAt, read?.endedAt]).toEqual(["2026-12-09T18:00:00.000Z", "2026-12-09T18:00:00.100Z"]);
  expect([command?.startedAt, command?.endedAt]).toEqual(["2026-12-09T18:00:01.000Z", "2026-12-09T18:00:13.000Z"]);
  expect(live?.startedAt).toBe("2026-12-09T18:00:14.000Z");
  expect(live?.endedAt).toBeUndefined();
});

// Fault: a step seen only as its completion event would show an invented "0.1s" (start and end are one event).
it("gives no end time when the step's only event is its completion", () => {
  const [only, typed] = canonicalChatToolActivities(run, [
    progress("t9", 1, "2026-12-09T18:00:00.000Z", "completed"),
    // A typed step first stored already settled has no settledAt: no duration either.
    agent("a9", 2, "2026-12-09T18:00:01.000Z", "completed"),
  ]);
  expect(only?.state).toBe("completed");
  expect(only?.endedAt).toBeUndefined();
  expect(typed?.endedAt).toBeUndefined();
});
