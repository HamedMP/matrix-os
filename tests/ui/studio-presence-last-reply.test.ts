// Detects (fid-shell, attention 'until the agent replies'): a snoozed terminal waking on any newer activity instead of
// the agent's reply; a reply time invented from the read clock (D58) or kept while the agent is working again; and an
// until-reply snooze that never wakes after the agent's next turn ends.
import { describe, expect, it } from "vitest";
import { effectiveAttention, type AttentionState } from "../../packages/contracts/src/studio/attention.js";
import { resolveTerminalAgentStatus, terminalAgentReplyAt } from "../../packages/contracts/src/terminal-agent-status.js";
import { presenceFromAgentStatus } from "../../packages/ui/src/studio/model/terminal-presence.js";

const NOW = 1_796_900_000_000;
const claude = { name: "claude", pid: 7, agent: "claude" };
const reported = (state: string, atMs: number | null, turn = 3, seenTurn = 3) => resolveTerminalAgentStatus({
  report: { state, app: "claude", atMs }, foreground: claude, turn, seenTurn, observedAtMs: NOW,
}, { nowMs: NOW });

describe("terminalAgentReplyAt", () => {
  it("is the core time of the agent's last non-working report: a turn end, a question, a done turn", () => {
    expect(terminalAgentReplyAt(reported("idle", NOW - 60_000))).toBe(NOW - 60_000);
    expect(terminalAgentReplyAt(reported("blocked", NOW - 5_000))).toBe(NOW - 5_000);
    expect(terminalAgentReplyAt(reported("idle", NOW - 1_000, 4, 3))).toBe(NOW - 1_000);
  });

  it("is null while the agent works, and when the core gave no time (never the read clock)", () => {
    expect(terminalAgentReplyAt(reported("working", NOW - 1_000))).toBeNull();
    expect(terminalAgentReplyAt(reported("idle", null))).toBeNull();
    expect(terminalAgentReplyAt(resolveTerminalAgentStatus({ foreground: claude, observedAtMs: NOW }, { nowMs: NOW }))).toBeNull();
  });

  it("dates a program that ended by its exit", () => {
    const exited = resolveTerminalAgentStatus({ finished: true, exitCode: 0, finishedAtMs: NOW - 2_000, observedAtMs: NOW }, { nowMs: NOW });
    expect(terminalAgentReplyAt(exited)).toBe(NOW - 2_000);
  });
});

describe("presence lastReplyAt drives until-reply snoozes", () => {
  const snoozed: AttentionState = {
    item: { kind: "native-terminal", computerId: "local", address: "t7" },
    snoozedAt: new Date(NOW - 30_000).toISOString(), snoozedUntil: null, snooze: "until-reply",
    settledAt: null, settleReason: null, archivedAt: null, scopes: [], revision: 1, updatedAt: new Date(NOW - 30_000).toISOString(),
  };
  const place = (status: ReturnType<typeof reported>) => {
    const presence = presenceFromAgentStatus(status);
    return effectiveAttention(snoozed, { status: presence.status === "needs-you" ? "needs-you" : presence.status === "working" ? "working" : "idle", lastReplyAt: presence.lastReplyAt ?? null }, { nowMs: NOW });
  };

  it("stays snoozed through the reply it was snoozed on and while the agent works, wakes on the next reply", () => {
    expect(presenceFromAgentStatus(reported("idle", NOW - 60_000)).lastReplyAt).toBe(new Date(NOW - 60_000).toISOString());
    expect(place(reported("idle", NOW - 60_000)).snoozed).toBe(true);
    expect(place(reported("working", NOW - 10_000)).snoozed).toBe(true);
    expect(place(reported("blocked", NOW - 1_000)).snoozed).toBe(false);
  });
});
