import { describe, expect, it } from "vitest";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { chatTabStatus, durationLabel, transcriptItems } from "./transcript";

const CHAT = "chat_0123456789abcdef0123456789abcdef";
const T0 = "2026-12-09T10:00:00.000Z";
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();

function run(overrides: Partial<CanonicalChatDetailResponse["runs"][number]> = {}): CanonicalChatDetailResponse["runs"][number] {
  return {
    id: "run_1", chatId: CHAT, turnId: "cturn_1", attempt: 1, driverKind: "opencode", instanceId: "opencode_default",
    selection: { instanceId: "opencode_default", model: "opencode:big-pickle" },
    interactionMode: "default", permissionMode: "supervised", status: "completed", outcome: "completed",
    startedAt: at(0), completedAt: at(72), historyBoundarySeq: 0,
    capabilitySnapshot: {
      revision: "r", rootChat: true, attachments: [], resources: [], tools: [], approvals: false, userInput: false,
      resume: true, cancellation: true, worktrees: "none", interactionModes: ["default"], permissionModes: ["supervised"],
    },
    createdAt: at(0), updatedAt: at(72),
    ...overrides,
  } as CanonicalChatDetailResponse["runs"][number];
}

function detail(overrides: Partial<CanonicalChatDetailResponse> = {}): CanonicalChatDetailResponse {
  return {
    record: {
      chat: {
        id: CHAT, ownerScope: { type: "personal", ownerId: "u" }, title: "Flaky", lifecycle: "active", attention: "none",
        revision: 3, messageCount: 2, createdAt: T0, updatedAt: T0,
      },
    },
    messages: [
      { id: "msg_u", chatId: CHAT, seq: 1, role: "user", state: "committed", turnId: "cturn_1", parts: [{ type: "text", text: "Why does it fail?" }], createdAt: T0 },
      { id: "msg_a", chatId: CHAT, seq: 2, role: "assistant", state: "committed", turnId: "cturn_1", runId: "run_1", parts: [{ type: "text", text: "Found it." }], createdAt: at(72) },
    ],
    turns: [{ id: "cturn_1", chatId: CHAT, clientRequestId: "req_1", baseMessageSeq: 0, inputMessageId: "msg_u", status: "completed", createdAt: T0, updatedAt: at(72) }],
    runs: [run()],
    activities: [
      { type: "agent.activity", id: "a1", chatId: CHAT, runId: "run_1", sequence: 1, occurredAt: at(1), activityId: "t1", kind: "dynamic_tool", label: "Read file", status: "completed", preview: "packages/gateway/src/reconnect.ts", previewKind: "path" },
      { type: "agent.activity", id: "a2", chatId: CHAT, runId: "run_1", sequence: 2, occurredAt: at(2), activityId: "t2", kind: "command", label: "Run command", status: "failed", preview: "bun run test", previewKind: "command" },
    ],
    ...overrides,
  } as CanonicalChatDetailResponse;
}

describe("transcriptItems", () => {
  it("orders a turn as user message, work log, then the reply, with model and time", () => {
    const items = transcriptItems(detail(), { modelLabel: () => "Big Pickle" });
    expect(items.map((item) => item.kind)).toEqual(["user", "work", "assistant"]);
    const work = items[1];
    expect(work).toMatchObject({ kind: "work", label: "Worked for 1m 12s", count: "· 2 steps", running: false });
    if (work?.kind !== "work") throw new Error("work");
    expect(work.steps.map((step) => [step.verb, step.target, step.state])).toEqual([
      ["Read", "packages/gateway/src/reconnect.ts", "done"],
      ["Ran", "bun run test", "failed"],
    ]);
    expect(items[2]).toMatchObject({ kind: "assistant", text: "Found it.", meta: "Big Pickle · 1m 12s", streaming: false });
  });

  it("shows a live work log and a streaming reply while the run is going", () => {
    const live = detail({
      runs: [run({ status: "running", outcome: undefined, completedAt: undefined })],
      messages: [
        detail().messages[0]!,
        { id: "msg_a", chatId: CHAT, seq: 2, role: "assistant", state: "pending", turnId: "cturn_1", runId: "run_1", parts: [{ type: "text", text: "Looking" }], createdAt: at(5) },
      ],
    });
    const items = transcriptItems(live, { now: Date.parse(at(48)) });
    expect(items[1]).toMatchObject({ kind: "work", label: "Working for 48s", running: true });
    expect(items[2]).toMatchObject({ kind: "assistant", streaming: true, text: "Looking" });
  });

  it("adds one failure notice with Retry only when the server offers it", () => {
    const failed = detail({
      runs: [run({ status: "failed", outcome: "failed" })],
      activities: [{
        type: "run.error", id: "e1", chatId: CHAT, runId: "run_1", sequence: 3, occurredAt: at(9),
        error: { code: "service_unavailable", safeMessage: "Service is busy. Try again shortly.", retryable: true, recoveryActions: ["retry"] },
      }],
    });
    const notice = transcriptItems(failed).find((item) => item.kind === "notice");
    expect(notice).toMatchObject({ kind: "notice", turnId: "cturn_1", tone: "failed", message: "Service is busy. Try again shortly." });
    if (notice?.kind !== "notice") throw new Error("notice");
    expect(notice.actions.map((action) => action.kind)).toEqual(["retry"]);
  });

  it("says a stopped run stopped, without a failure tone", () => {
    const stopped = detail({ runs: [run({ status: "aborted", outcome: "aborted" })], activities: [] });
    expect(transcriptItems(stopped).find((item) => item.kind === "notice")).toMatchObject({ tone: "stopped", message: "Stopped." });
  });
});

describe("chatTabStatus", () => {
  it("maps the latest run to a tab status", () => {
    expect(chatTabStatus(detail())).toBe("done");
    expect(chatTabStatus(detail({ runs: [run({ status: "running", outcome: undefined, completedAt: undefined })] }))).toBe("working");
    expect(chatTabStatus(detail({ runs: [run({ status: "waiting_for_approval", outcome: undefined, completedAt: undefined })] }))).toBe("needs-you");
    expect(chatTabStatus(detail({ runs: [run({ status: "failed", outcome: "failed" })] }))).toBe("failed");
    expect(chatTabStatus(detail({ runs: [] }))).toBe("idle");
  });

  // After Stop, the stopped turn can be run again from the transcript.
  it("offers Retry on the latest stopped turn", () => {
    const items = transcriptItems(detail({ runs: [run({ status: "aborted", outcome: "aborted" } as never)] }));
    const notice = items.find((item) => item.kind === "notice");
    expect(notice).toMatchObject({ tone: "stopped", actions: [{ kind: "retry", label: "Retry" }] });
  });

  // Fault: every finished chat kept a green "Done" dot forever, so nothing stood out.
  it("goes quiet once the completion has been seen", () => {
    const seen = detail();
    const record = { ...seen.record, latestSuccessfulCompletion: { runId: "run_1", completedAt: T0, unacknowledged: false } };
    expect(chatTabStatus({ ...seen, record })).toBe("idle");
    expect(chatTabStatus({ ...seen, record: { ...record, latestSuccessfulCompletion: { ...record.latestSuccessfulCompletion, unacknowledged: true } } })).toBe("done");
  });
});

describe("durationLabel", () => {
  it("is short", () => {
    expect(durationLabel(9_000)).toBe("9s");
    expect(durationLabel(72_000)).toBe("1m 12s");
    expect(durationLabel(3_600_000)).toBe("1h 0m");
  });
});
