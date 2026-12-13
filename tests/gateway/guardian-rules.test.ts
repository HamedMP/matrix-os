import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { IncidentSummarySchema } from "@matrix-os/contracts/onboarding-guardian";
import {
  MAX_SUMMARIES_PER_HOUR,
  RING_BUFFER_LINES,
  createRuleState,
  evaluateLine,
  unitBufferSizes,
  type RuleState,
} from "../../packages/gateway/src/guardian/watcher/rules.js";
import { extractAction } from "../../packages/gateway/src/guardian/watcher/actions.js";
import { createIncidentQueue } from "../../packages/gateway/src/guardian/watcher/queue.js";

const identity = { handle: "alice", clerkUserId: "user_abc123" };
const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const SEC = 1_000;
const MIN = 60 * SEC;

function feed(state: RuleState, lines: Array<{ unit?: string; message: string; at: number }>) {
  return lines.map((line) => evaluateLine(state, { unit: line.unit ?? "matrix-gateway", ...line })).filter(Boolean);
}

const EXIT = "matrix-gateway.service: Main process exited, code=exited, status=1/FAILURE";
const HTTP_500 = JSON.stringify({ route: "/api/chats/secret-chat-id/send", status: 503, msg: "upstream /home/matrix/private.txt" });

describe("guardian rules: thresholds", () => {
  it("crash_loop fires on the 3rd process exit inside 5 minutes, not the 2nd", () => {
    const state = createRuleState(identity);
    expect(evaluateLine(state, { unit: "matrix-gateway", message: EXIT, at: T0 })).toBeNull();
    expect(evaluateLine(state, { unit: "matrix-gateway", message: EXIT, at: T0 + 2 * MIN })).toBeNull();
    const summary = evaluateLine(state, { unit: "matrix-gateway", message: EXIT, at: T0 + 5 * MIN });
    expect(summary).toMatchObject({ ruleId: "crash_loop", service: "matrix-gateway", count: 3 });
  });

  it("crash_loop ignores exits older than 5 minutes", () => {
    const state = createRuleState(identity);
    feed(state, [{ message: EXIT, at: T0 }, { message: EXIT, at: T0 + 3 * MIN }]);
    expect(evaluateLine(state, { unit: "matrix-gateway", message: EXIT, at: T0 + 5 * MIN + 1 })).toBeNull();
  });

  it("crash_loop counts per unit", () => {
    const state = createRuleState(identity);
    feed(state, [{ message: EXIT, at: T0 }, { message: EXIT, at: T0 + SEC }]);
    expect(evaluateLine(state, { unit: "matrix-shell.service", message: "matrix-shell.service: Main process exited, code=killed", at: T0 + 2 * SEC })).toBeNull();
  });

  it("crash_loop still fires when 1,000 non-signal lines separate each crash cycle", () => {
    const state = createRuleState(identity);
    let at = T0;
    let summary = null;
    for (let cycle = 0; cycle < 3; cycle += 1) {
      for (let i = 0; i < 1_000; i += 1) {
        expect(evaluateLine(state, { unit: "matrix-gateway", message: `[gateway] booting step ${i}`, at: (at += 50) })).toBeNull();
      }
      summary = evaluateLine(state, { unit: "matrix-gateway", message: EXIT, at: (at += 50) });
    }
    expect(at - T0).toBeLessThanOrEqual(5 * MIN);
    expect(summary).toMatchObject({ ruleId: "crash_loop", count: 3 });
    expect(Math.max(...unitBufferSizes(state))).toBe(3);
  });

  it("http_5xx_burst fires on the 10th 5xx inside 1 minute, not the 9th", () => {
    const state = createRuleState(identity);
    const nine = Array.from({ length: 9 }, (_, i) => ({ message: HTTP_500, at: T0 + i * SEC }));
    expect(feed(state, nine)).toHaveLength(0);
    const summary = evaluateLine(state, { unit: "matrix-gateway", message: HTTP_500, at: T0 + MIN });
    expect(summary).toMatchObject({ ruleId: "http_5xx_burst", errorClass: "http_5xx", count: 10, action: "api/chats" });
  });

  it("http_5xx_burst ignores 5xx older than 1 minute and non-5xx statuses", () => {
    const state = createRuleState(identity);
    feed(state, Array.from({ length: 9 }, (_, i) => ({ message: HTTP_500, at: T0 + i * SEC })));
    expect(evaluateLine(state, { unit: "matrix-gateway", message: HTTP_500, at: T0 + MIN + 1 })).toBeNull();
    const fresh = createRuleState(identity);
    const ok = JSON.stringify({ route: "/api/chats", status: 404 });
    expect(feed(fresh, Array.from({ length: 30 }, (_, i) => ({ message: ok, at: T0 + i })))).toHaveLength(0);
  });

  it("http_5xx_burst reads plain request log lines", () => {
    const state = createRuleState(identity);
    const lines = Array.from({ length: 10 }, (_, i) => ({ unit: "matrix-shell", message: `--> GET /settings 502 12ms`, at: T0 + i }));
    expect(feed(state, lines)).toEqual([expect.objectContaining({ ruleId: "http_5xx_burst", service: "matrix-shell", action: "unknown" })]);
  });

  it("provider_auth_failed fires on the first provider authentication failure", () => {
    const state = createRuleState(identity);
    expect(evaluateLine(state, { unit: "matrix-gateway", message: "[chat] request ok", at: T0 })).toBeNull();
    expect(evaluateLine(state, { unit: "matrix-gateway", message: "[provider-workflow] Pi native authentication failed: invalid_key", at: T0 }))
      .toMatchObject({ ruleId: "provider_auth_failed", errorClass: "provider_auth" });
  });

  it("never reads user prompts in structured records, only their failure fields", () => {
    const state = createRuleState(identity);
    const ok = { source: "web", prompt: "explain authentication_error and build_failed", result: "ok", durationMs: 12 };
    expect(evaluateLine(state, { unit: "matrix-gateway", message: JSON.stringify(ok), at: T0 })).toBeNull();
    const failedPrompt = { ...ok, result: "error", error: { name: "TimeoutError", message: "timed out" } };
    expect(evaluateLine(state, { unit: "matrix-gateway", message: JSON.stringify(failedPrompt), at: T0 })).toBeNull();
    const authFailure = { ...ok, prompt: "hello", result: "error", error: { name: "Error", message: "401 authentication_error: invalid x-api-key" } };
    expect(evaluateLine(state, { unit: "matrix-gateway", message: JSON.stringify(authFailure), at: T0 }))
      .toMatchObject({ ruleId: "provider_auth_failed", errorClass: "provider_auth" });
  });

  it("chat_run_failed fires on a run.completed outcome=failed diagnostic, in text or JSON", () => {
    const text = createRuleState(identity);
    expect(evaluateLine(text, { unit: "matrix-gateway", message: "[chat/orchestrator] run.completed outcome=aborted", at: T0 })).toBeNull();
    expect(evaluateLine(text, { unit: "matrix-gateway", message: "[chat/orchestrator] run.completed outcome=failed stage=provider category=network", at: T0 }))
      .toMatchObject({ ruleId: "chat_run_failed", errorClass: "chat_run_network" });
    const json = createRuleState(identity);
    expect(evaluateLine(json, { unit: "matrix-gateway", message: JSON.stringify({ type: "run.completed", outcome: "failed", category: "totally free text!" }), at: T0 }))
      .toMatchObject({ ruleId: "chat_run_failed", errorClass: "chat_run_unknown" });
  });

  it("app_build_failed fires on the first failed app build", () => {
    const state = createRuleState(identity);
    expect(evaluateLine(state, { unit: "matrix-gateway", message: "[app-runtime] build ok", at: T0 })).toBeNull();
    expect(evaluateLine(state, { unit: "matrix-gateway", message: "[app-runtime] status=build_failed stage=install", at: T0 }))
      .toMatchObject({ ruleId: "app_build_failed", errorClass: "app_build_failed" });
  });

  it("repeated_action_failure fires on the 3rd failure of the same known action inside 5 minutes", () => {
    const state = createRuleState(identity);
    const fail = (path: string) => JSON.stringify({ errorId: "mx-1", source: "shell-error-boundary", path, message: "boom secret" });
    expect(feed(state, [
      { message: fail("/api/files/a"), at: T0 },
      { message: fail("/api/apps/x"), at: T0 + SEC },
      { message: fail("/api/files/b"), at: T0 + 2 * MIN },
    ])).toHaveLength(0);
    expect(evaluateLine(state, { unit: "matrix-gateway", message: fail("/api/files/c"), at: T0 + 5 * MIN }))
      .toMatchObject({ ruleId: "repeated_action_failure", action: "api/files", count: 3 });
  });

  it("repeated_action_failure groups the shell's real error-boundary reports, which carry browser paths", () => {
    for (const [source, action] of [
      ["shell-error-boundary", "shell/error-boundary"],
      ["shell-global-error-boundary", "shell/global-error"],
    ] as const) {
      const state = createRuleState(identity);
      const fail = (path: string) => JSON.stringify({ errorId: "mx-1", source, path, message: "boom secret" });
      expect(feed(state, [{ message: fail("/"), at: T0 }, { message: fail("/settings"), at: T0 + SEC }])).toHaveLength(0);
      expect(evaluateLine(state, { unit: "matrix-gateway", message: fail("/apps/notes"), at: T0 + 2 * SEC }))
        .toMatchObject({ ruleId: "repeated_action_failure", action, count: 3 });
    }
  });

  it("repeated_action_failure does not group unknown actions or failures older than 5 minutes", () => {
    const state = createRuleState(identity);
    const unknown = JSON.stringify({ level: "error", route: "/not-a-known-route" });
    expect(feed(state, Array.from({ length: 10 }, (_, i) => ({ message: unknown, at: T0 + i })))).toHaveLength(0);
    const old = createRuleState(identity);
    const fail = JSON.stringify({ level: "error", action: "chat" });
    feed(old, [{ message: fail, at: T0 }, { message: fail, at: T0 + MIN }]);
    expect(evaluateLine(old, { unit: "matrix-gateway", message: fail, at: T0 + 5 * MIN + 1 })).toBeNull();
  });

  it("drops lines from units outside the watched set", () => {
    const state = createRuleState(identity);
    expect(evaluateLine(state, { unit: "sshd.service", message: "[app-runtime] build_failed", at: T0 })).toBeNull();
    expect(unitBufferSizes(state).every((size) => size === 0)).toBe(true);
  });
});

describe("guardian rules: flood safety and rate limits", () => {
  it("50k identical error lines produce 1 summary and buffers stay at 500", () => {
    const state = createRuleState(identity);
    const summaries = [];
    for (let i = 0; i < 50_000; i += 1) {
      const summary = evaluateLine(state, { unit: "matrix-gateway", message: HTTP_500, at: T0 + Math.floor(i / 100) });
      if (summary) summaries.push(summary);
    }
    expect(summaries).toHaveLength(1);
    expect(Math.max(...unitBufferSizes(state))).toBe(RING_BUFFER_LINES);
    expect(RING_BUFFER_LINES).toBe(500);
  });

  it("sends at most 1 summary per rule per hour", () => {
    const state = createRuleState(identity);
    const build = "[app-runtime] build_failed";
    expect(evaluateLine(state, { unit: "matrix-gateway", message: build, at: T0 })).not.toBeNull();
    expect(evaluateLine(state, { unit: "matrix-gateway", message: build, at: T0 + 60 * MIN - 1 })).toBeNull();
    expect(evaluateLine(state, { unit: "matrix-gateway", message: build, at: T0 + 60 * MIN })).not.toBeNull();
  });

  it("never exceeds 10 summaries in a sliding hour, even across every rule and unit", () => {
    const state = createRuleState(identity);
    const messages = [
      "[app-runtime] build_failed",
      "[provider] authentication failed",
      "run.completed outcome=failed",
      JSON.stringify({ level: "error", action: "chat" }),
      EXIT,
    ];
    const units = ["matrix-gateway", "matrix-shell", "matrix-sync-agent", "matrix-code"];
    const sentAt: number[] = [];
    for (let minute = 0; minute < 180; minute += 1) {
      for (const unit of units) {
        for (const message of messages) {
          const at = T0 + minute * MIN;
          if (evaluateLine(state, { unit, message, at })) sentAt.push(at);
        }
      }
    }
    for (const at of sentAt) expect(sentAt.filter((other) => other > at - 60 * MIN && other <= at).length).toBeLessThanOrEqual(10);
  });

  it("enforces the total hourly cap independently of the per-rule cap", () => {
    expect(MAX_SUMMARIES_PER_HOUR).toBe(10);
    const state = createRuleState(identity, { maxSummariesPerHour: 2 });
    const messages = ["[app-runtime] build_failed", "[provider] authentication failed", "run.completed outcome=failed"];
    const sent = messages.filter((message) => evaluateLine(state, { unit: "matrix-gateway", message, at: T0 }));
    expect(sent).toHaveLength(2);
    expect(evaluateLine(state, { unit: "matrix-gateway", message: messages[2]!, at: T0 + 60 * MIN })).not.toBeNull();
  });
});

describe("guardian rules: summary privacy", () => {
  it("emits a schema-valid summary under 2 KB with no input text", () => {
    const state = createRuleState(identity);
    const secret = "sk-ant-SECRET /home/matrix/home/notes.md chat says hello";
    const line = JSON.stringify({ route: `/api/chats/${secret}`, status: 500, message: secret, action: secret });
    let summary = null;
    for (let i = 0; i < 10; i += 1) summary = evaluateLine(state, { unit: "matrix-gateway.service", message: line, at: T0 + i }) ?? summary;
    expect(summary).not.toBeNull();
    expect(IncidentSummarySchema.safeParse(summary).success).toBe(true);
    const json = JSON.stringify(summary);
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(2048);
    for (const fragment of ["SECRET", "notes", "hello", "sk-ant", "/home"]) expect(json).not.toContain(fragment);
    expect(summary).toMatchObject({ handle: "alice", clerkUserId: "user_abc123", phase: "first_run", at: new Date(T0 + 9).toISOString() });
  });

  it("fingerprints are the first 16 hex of sha256(errorClass + unit)", () => {
    const state = createRuleState(identity);
    const summary = evaluateLine(state, { unit: "matrix-gateway", message: "[app-runtime] build_failed", at: T0 });
    const expected = createHash("sha256").update("app_build_failed:matrix-gateway").digest("hex").slice(0, 16);
    expect(summary?.fingerprint).toBe(expected);
  });

  it("only maps allowlisted structured fields to an action", () => {
    expect(extractAction({ path: "/api/chats/c_123/messages" })).toBe("api/chats");
    expect(extractAction({ route: "/api/../../etc/passwd" })).toBe("unknown");
    expect(extractAction({ action: "chat" })).toBe("chat");
    expect(extractAction({ action: "delete /home/matrix" })).toBe("unknown");
    expect(extractAction({ source: "shell-error-boundary" })).toBe("shell/error-boundary");
    expect(extractAction({ source: "shell-global-error-boundary" })).toBe("shell/global-error");
    expect(extractAction({ source: "error-boundary" })).toBe("unknown");
    expect(extractAction({})).toBe("unknown");
    expect(extractAction({ path: 42 })).toBe("unknown");
  });
});

describe("guardian incident queue", () => {
  it("caps at 200 entries and drops the oldest", () => {
    const queue = createIncidentQueue<number>(200);
    for (let i = 0; i < 250; i += 1) queue.push(i);
    expect(queue.size()).toBe(200);
    expect(queue.dropped()).toBe(50);
    expect(queue.peek()).toBe(50);
    queue.shift();
    expect(queue.peek()).toBe(51);
  });
});
