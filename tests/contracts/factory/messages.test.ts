import { describe, expect, it } from "vitest";
import {
  FACTORY_RELAY_MESSAGE_TYPES, FactoryRelayMessageSchema, factoryMessageAllowedFor, parseFactoryRelayMessage,
  type FactoryRelayMessage,
} from "@matrix-os/contracts/factory";

const AT = "2026-11-29T10:00:00.000Z";
const RUN = "run_abcdef123456";
const STG = "stg_abcdef123456";
const EMP = "emp_abcdef123456";
const THR = "thr_abcdef123456";
const MSG = "msg_abcdef123456";
const card = { taskId: "task_1", key: "MOS-41", title: "Fix login", description: "Card text; $(rm -rf /)", url: null, linearIdentifier: "ENG-600", linearUrl: null };
const message = { messageId: MSG, authorName: "Nima", channel: "slack", member: true, body: "use the toggle", at: AT };

const SAMPLE_MESSAGES: Record<FactoryRelayMessage["type"], unknown> = {
  "stage.dispatch": {
    type: "stage.dispatch", stageRunId: STG, runId: RUN, threadId: THR, employeeId: EMP, factoryId: "matrix-os", factoryVersion: 1,
    stageId: "implement", stageKind: "implement", attempt: 1, role: { id: "engineer", version: 1, content: "---\n---\nBuild." },
    harness: "claude", model: "default", accessSource: "own_login", repo: "HamedMP/matrix-os", baseRef: "main", branch: null, prNumber: null,
    card, threadDigest: "", prior: {}, budgets: { maxStageMinutes: 120, maxCostUsd: 25, maxTurns: 3, stallMinutes: 15 },
    options: { pr: { title: "{type}({scope}): {summary}" } },
  },
  "stage.message": { type: "stage.message", stageRunId: STG, runId: RUN, messages: [message] },
  "stage.cancel": { type: "stage.cancel", stageRunId: STG, runId: RUN, reason: "cancelled" },
  "respond.dispatch": {
    type: "respond.dispatch", stageRunId: STG, runId: null, threadId: THR, employeeId: EMP, role: null, harness: "codex", model: null,
    accessSource: "matrix_ai", repo: null, branch: null, card: null, threadDigest: "", prior: {}, messages: [message],
    budgets: { maxMinutes: 5, maxCostUsd: 1 },
  },
  "employee.status.request": { type: "employee.status.request", employeeId: EMP },
  "stage.event": { type: "stage.event", stageRunId: STG, runId: RUN, employeeId: EMP, seq: 3, at: AT, event: { kind: "progress", summary: "Writing tests" } },
  "employee.status": {
    type: "employee.status", employeeId: EMP, slot: "ada", status: "ready", activeStageRunId: null,
    harnesses: [{ harness: "claude", installed: true, loggedIn: true }], at: AT,
  },
  "linear.event": { type: "linear.event", eventId: "evt_1", kind: "agent_session.created", organizationId: "org_1", receivedAt: AT, payload: { a: 1 } },
  "slack.event": { type: "slack.event", eventId: "Ev1", kind: "app_mention", teamId: "T0123456789", channel: "C0123456789", receivedAt: AT, payload: {} },
  "github.event": { type: "github.event", deliveryId: "d1", event: "pull_request_review", repo: "HamedMP/matrix-os", receivedAt: AT, payload: {} },
};

describe("relay messages", () => {
  it("round-trips every relay type through JSON", () => {
    expect(Object.keys(SAMPLE_MESSAGES).sort()).toEqual([...FACTORY_RELAY_MESSAGE_TYPES].sort());
    for (const sample of Object.values(SAMPLE_MESSAGES)) {
      const parsed = FactoryRelayMessageSchema.parse(sample);
      expect(parseFactoryRelayMessage(JSON.stringify(parsed))).toEqual({ ok: true, message: parsed });
    }
  });

  it("round-trips every stage event kind", () => {
    const events = [
      { kind: "accepted" }, { kind: "started", terminalRef: "term.main.t1" }, { kind: "progress", summary: "x" },
      { kind: "usage", inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.1, costBasis: "api_equivalent" },
      { kind: "pr_opened", prNumber: 3770, prUrl: "https://github.com/HamedMP/matrix-os/pull/3770", branch: "factory/run_x-fix", headSha: "a".repeat(40) },
      { kind: "review_round", round: 1, findings: 3, blocking: 1, summary: "3 findings" },
      { kind: "reply", body: "On it", replyTo: MSG }, { kind: "ask", questionKind: "approve", prompt: "Open the PR?", options: [] },
      { kind: "finished", result: { summary: "done" } }, { kind: "failed", code: "stalled", retryable: true },
      { kind: "messages_untyped", messageIds: [MSG] },
    ];
    for (const event of events) {
      const value = { ...(SAMPLE_MESSAGES["stage.event"] as object), event };
      expect(parseFactoryRelayMessage(JSON.stringify(value)).ok).toBe(true);
    }
  });

  it("bounds the untyped message report to 1-100 valid message ids", () => {
    const parse = (messageIds: unknown) => parseFactoryRelayMessage(JSON.stringify({ ...(SAMPLE_MESSAGES["stage.event"] as object), event: { kind: "messages_untyped", messageIds } })).ok;
    expect(parse([])).toBe(false);
    expect(parse(Array.from({ length: 101 }, () => MSG))).toBe(false);
    expect(parse(["not an id"])).toBe(false);
  });

  it("rejects bodies over 64 KiB serialized, as a string or as an object", () => {
    const big = { ...(SAMPLE_MESSAGES["linear.event"] as object), payload: { blob: "x".repeat(65 * 1024) } };
    expect(parseFactoryRelayMessage(JSON.stringify(big))).toEqual({ ok: false, code: "payload_too_large" });
    expect(parseFactoryRelayMessage(big)).toEqual({ ok: false, code: "payload_too_large" });
    expect(FactoryRelayMessageSchema.safeParse(big).success).toBe(false);
  });

  it("rejects an unknown type, malformed JSON and extra keys", () => {
    expect(parseFactoryRelayMessage({ type: "stage.exec", stageRunId: STG })).toEqual({ ok: false, code: "invalid_request" });
    expect(parseFactoryRelayMessage("{not json")).toEqual({ ok: false, code: "invalid_request" });
    expect(parseFactoryRelayMessage({ ...(SAMPLE_MESSAGES["stage.cancel"] as object), shell: "x" }).ok).toBe(false);
  });

  it("requires an integer seq on stage events", () => {
    for (const seq of [1.5, "3", 0, undefined]) {
      expect(parseFactoryRelayMessage({ ...(SAMPLE_MESSAGES["stage.event"] as object), seq }).ok).toBe(false);
    }
  });

  it("allows each type only on the computer role that receives it", () => {
    expect(factoryMessageAllowedFor("runner", "stage.dispatch")).toBe(true);
    expect(factoryMessageAllowedFor("coordinator", "stage.dispatch")).toBe(false);
    expect(factoryMessageAllowedFor("coordinator", "stage.event")).toBe(true);
    expect(factoryMessageAllowedFor("runner", "linear.event")).toBe(false);
  });
});
