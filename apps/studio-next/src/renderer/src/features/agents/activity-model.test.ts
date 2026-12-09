import { describe, expect, it } from "vitest";
import type { ActivityInboxItem, WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import { cardFor, chipCounts, chipLabel, findCycle, leaseSeconds, matchesChip, partialSummary } from "./activity-model";

// The Activity tab is how a person finds a stuck agent: a wrong chip hides it, a missed cycle hides
// a deadlock, and a silent unreachable computer reads as "all caught up" when it isn't.

const item = (over: Partial<ActivityInboxItem>): ActivityInboxItem => ({
  id: "6f1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c", source: "watchdog", sourceRef: "pane:ws11-team", kind: "stalled", state: "open",
  revision: 1, title: "No progress for 14 min", preview: "Idle since 13:58 · re-ping in 16m.", harness: "opencode", computerId: "kiki",
  target: { kind: "terminal", workspaceId: "ws11", tabId: "ws11-team" }, actions: [], suggestedReplies: [],
  readAt: null, readDevice: null, snoozedUntil: null, createdAt: "2026-12-09T13:58:00Z", updatedAt: "2026-12-09T13:58:00Z", seq: 1,
  ...over,
});

const party = (id: string) => ({ kind: "node" as const, id, name: id });
const edge = (id: string, waiter: string, target: string): WaitEdge => ({
  id, waiter: party(waiter), target: party(target), reason: "wait", leaseExpiresAt: "2026-12-09T14:02:22Z",
});

describe("agents activity model", () => {
  it("sorts items into Questions, Permissions, Stalled and Deadlock", () => {
    const items = [item({ kind: "decision" }), item({ kind: "approval" }), item({ kind: "stalled" }), item({ kind: "deadlock" }), item({ kind: "done", source: "terminal" })];
    expect(chipCounts(items)).toEqual({ all: 4, questions: 1, permissions: 1, stalled: 1, deadlock: 1 });
    expect(items.filter((candidate) => matchesChip(candidate, "permissions")).map((candidate) => candidate.kind)).toEqual(["approval"]);
    expect(chipLabel("stalled", 1, true)).toBe("Stalled · 1");
    expect(chipLabel("stalled", 1, false)).toBe("Stalled");
  });

  it("files the prevented-wait note under Deadlock and watchdog notes under Stalled, without counting them", () => {
    const prevented = item({ kind: "info", source: "wait", sourceRef: "wait:prevented" });
    const stale = item({ kind: "info", source: "watchdog", sourceRef: "pane:ws11-team:stale" });
    expect(matchesChip(prevented, "deadlock")).toBe(true);
    expect(matchesChip(stale, "stalled")).toBe(true);
    expect(chipCounts([prevented, stale]).all).toBe(0);
  });

  it("draws a stalled card with its pane, harness and computer", () => {
    expect(cardFor(item({}), "kiki-staging")).toMatchObject({
      tone: "stalled", context: "ws11-team · opencode · kiki-staging", pill: { label: "Stalled" }, title: "No progress for 14 min",
    });
  });

  it("says which computers did not answer instead of 'all caught up'", () => {
    const summary = partialSummary([
      { slot: "primary", label: "Main computer", state: "ok", open: 0, ms: 120 },
      { slot: "mac", label: "This Mac", state: "ok", open: 0, ms: 84 },
      { slot: "kiki", label: "kiki-staging", state: "ok", open: 0, ms: 210 },
      { slot: "build", label: "build-server", state: "unreachable", open: 0, ms: null },
    ]);
    expect(summary?.title).toBe("Caught up on 3 of 4 computers");
    expect(summary?.detail).toBe("build-server unreachable");
    expect(partialSummary([{ slot: "primary", label: "Main", state: "ok", open: 0, ms: 1 }])).toBeNull();
  });

  it("finds a two-agent wait cycle and ignores a plain chain", () => {
    expect(findCycle([edge("e1", "a", "b"), edge("e2", "b", "c")])).toBeNull();
    expect(findCycle([edge("e1", "ws4-agents", "ws15-billing"), edge("e2", "ws15-billing", "ws4-agents")])?.map((candidate) => candidate.id)).toEqual(["e1", "e2"]);
  });

  it("counts lease seconds down to zero", () => {
    expect(leaseSeconds({ leaseExpiresAt: "2026-12-09T14:02:22Z" }, new Date("2026-12-09T14:00:00Z"))).toBe(142);
    expect(leaseSeconds({ leaseExpiresAt: "2026-12-09T14:02:22Z" }, new Date("2026-12-09T15:00:00Z"))).toBe(0);
  });
});
