import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  MobileActionRequestSchema,
  MobileActionResultSchema,
  MobileCapabilitiesRequestSchema,
  PushApprovalPayloadSchema,
  mobileActionProofMessage,
} from "../../packages/contracts/src/mobile.js";

const b64 = "A".repeat(43);

describe("mobile contracts (spec 2794 §5)", () => {
  it("accepts a well-formed action request and rejects extras", () => {
    const request = { token: b64, decision: "approve", clientRequestId: "00000000-0000-4000-8000-000000000001", issuedAt: 1, proof: b64 };
    expect(MobileActionRequestSchema.parse(request)).toEqual(request);
    expect(MobileActionRequestSchema.safeParse({ ...request, approvalId: "x" }).success).toBe(false);
    expect(MobileActionRequestSchema.safeParse({ ...request, decision: "allow_session" }).success).toBe(false);
    expect(MobileActionRequestSchema.safeParse({ ...request, token: "short" }).success).toBe(false);
  });

  it("caps capabilities at 8 known values", () => {
    const base = { pushTokenHash: "a".repeat(64), appBuild: "58.1", deviceSecret: b64 };
    expect(MobileCapabilitiesRequestSchema.safeParse({ ...base, capabilities: ["actions_v1"] }).success).toBe(true);
    expect(MobileCapabilitiesRequestSchema.safeParse({ ...base, capabilities: ["root"] }).success).toBe(false);
    expect(MobileCapabilitiesRequestSchema.safeParse({ ...base, capabilities: Array(9).fill("actions_v1") }).success).toBe(false);
  });

  it("round-trips results and payloads (property)", () => {
    fc.assert(fc.property(
      fc.oneof(
        fc.constant({ result: "applied" as const }),
        fc.constant({ result: "expired" as const }),
        fc.constantFrom("approve" as const, "deny" as const).map((decision) => ({ result: "already_decided" as const, decision })),
      ),
      (result) => JSON.stringify(MobileActionResultSchema.parse(JSON.parse(JSON.stringify(result)))) === JSON.stringify(result),
    ));
    fc.assert(fc.property(fc.integer({ min: 0, max: 1_000_000 }), fc.integer({ min: 0, max: 1e9 }), (diffLines, revision) => {
      const payload = { v: 1 as const, approvalId: "apr_1", revision, actionToken: b64, diffLines };
      return PushApprovalPayloadSchema.parse(JSON.parse(JSON.stringify(payload))).diffLines === diffLines;
    }));
  });

  it("binds every field into the proof message", () => {
    const a = mobileActionProofMessage("h", "approve", "id", 1);
    expect(a).not.toBe(mobileActionProofMessage("h", "deny", "id", 1));
    expect(a).not.toBe(mobileActionProofMessage("h", "approve", "id", 2));
    expect(a).not.toBe(mobileActionProofMessage("h2", "approve", "id", 1));
  });
});

import { mobileFlagEnabled, parseMobileFlagOverrides, studioSessionsFromWorkspaces } from "../../packages/contracts/src/mobile.js";

describe("shared mobile helpers", () => {
  it("parses MATRIX_FLAGS and honors parents", () => {
    const values = parseMobileFlagOverrides("studio_v2,studio_v2_mobile,ws17_widgets,bogus");
    expect(mobileFlagEnabled("ws17_widgets", values)).toBe(true);
    expect(mobileFlagEnabled("ws17_widgets", { ...values, studio_v2: false })).toBe(false);
    expect(mobileFlagEnabled("studio_v2_mobile", parseMobileFlagOverrides("all,-studio_v2_mobile"))).toBe(false);
    expect(Object.keys(values)).not.toContain("bogus");
  });

  it("turns the terminal list into Studio rows and skips malformed entries", () => {
    const rows = studioSessionsFromWorkspaces("a:primary", {
      workspaces: [
        { id: "tws_1", projectId: "matrix-os", tabs: [
          { id: "tt_1", name: "fix-ci", status: "running", revision: 2, agent: { providerId: "claude" } },
          { id: "tt_2", name: "old", status: "exited", revision: 1 },
          { bad: true },
        ] },
        "junk",
      ],
    });
    expect(rows.map((r) => [r.id, r.status, r.agent, r.project])).toEqual([
      ["tws_1:tt_1", "working", "claude", "matrix-os"],
      ["tws_1:tt_2", "done", undefined, "matrix-os"],
    ]);
    expect(studioSessionsFromWorkspaces("a:primary", { nope: 1 })).toEqual([]);
  });

  it("reads a plain shell whose process is alive as Idle, not Working (M2.1 judged off on QA)", () => {
    const rows = studioSessionsFromWorkspaces("a:primary", {
      workspaces: [{ id: "tws_1", tabs: [
        { id: "tt_shell", name: "bold-fjord", status: "running", revision: 1 },
        { id: "tt_agent", name: "fix-ci", status: "running", revision: 1, agent: { providerId: "codex" } },
        { id: "tt_broken", name: "broken", status: "failed", revision: 1 },
      ] }],
    });
    expect(rows.map((row) => [row.name, row.status])).toEqual([
      ["bold-fjord", "idle"],
      ["fix-ci", "working"],
      ["broken", "failed"],
    ]);
  });
});

import fc2 from "fast-check";
import { NATIVE_PROMPT_COOLDOWN_MS, WEB_PROMPT_COOLDOWN_MS, pushBlockedRow, shouldShowPushPrePrompt } from "../../packages/contracts/src/mobile.js";

describe("push permission timing (MB-A7, 83.10)", () => {
  const base = { surface: "native" as const, permission: "undetermined" as const, agentStarted: true, needsYouNow: false, lastDismissedAt: null };
  it("never prompts before the first agent ran, and never once decided", () => {
    expect(shouldShowPushPrePrompt({ ...base, agentStarted: false }, 0)).toBe(false);
    expect(shouldShowPushPrePrompt(base, 0)).toBe(true);
    expect(shouldShowPushPrePrompt({ ...base, permission: "denied" }, 0)).toBe(false);
    expect(shouldShowPushPrePrompt({ ...base, permission: "granted" }, 0)).toBe(false);
  });
  it("after Not now asks again only when something needs the user, after 7 days native and 14 days web", () => {
    const dismissed = { ...base, lastDismissedAt: 0 };
    expect(shouldShowPushPrePrompt({ ...dismissed, needsYouNow: false }, NATIVE_PROMPT_COOLDOWN_MS)).toBe(false);
    expect(shouldShowPushPrePrompt({ ...dismissed, needsYouNow: true }, NATIVE_PROMPT_COOLDOWN_MS - 1)).toBe(false);
    expect(shouldShowPushPrePrompt({ ...dismissed, needsYouNow: true }, NATIVE_PROMPT_COOLDOWN_MS)).toBe(true);
    expect(shouldShowPushPrePrompt({ ...dismissed, surface: "web", needsYouNow: true }, NATIVE_PROMPT_COOLDOWN_MS)).toBe(false);
    expect(shouldShowPushPrePrompt({ ...dismissed, surface: "web", needsYouNow: true }, WEB_PROMPT_COOLDOWN_MS)).toBe(true);
  });
  it("never prompts within the cooldown (property)", () => {
    fc2.assert(fc2.property(fc2.integer({ min: 0, max: 1e12 }), fc2.integer({ min: 0, max: NATIVE_PROMPT_COOLDOWN_MS - 1 }), fc2.boolean(), (at, gap, needs) =>
      !shouldShowPushPrePrompt({ ...base, lastDismissedAt: at, needsYouNow: needs }, at + gap)));
  });
  it("gives a blocked device an honest row", () => {
    expect(pushBlockedRow("denied", "native")?.title).toBe("Turn on notifications");
    expect(pushBlockedRow("denied", "web")?.title).toBe("This browser blocks notifications");
    expect(pushBlockedRow("granted", "web")).toBeNull();
  });
});

import { childStrip, finishedChip, spawnTargets, SpawnRequestSchema, type AgentNode } from "../../packages/contracts/src/mobile.js";

describe("steer, spawn and children (MB-V4..V6)", () => {
  const node = (id: string, status: AgentNode["status"], startedAt = 0): AgentNode => ({ id, name: id, status, where: { label: "Main" }, startedAt });
  it("puts needs-you children first, caps at 6 and folds finished ones", () => {
    const strip = childStrip([node("a", "working", 1), node("b", "needs_you", 2), node("c", "done"), ...Array.from({ length: 6 }, (_, i) => node(`w${i}`, "working", 10 + i))]);
    expect(strip.cards[0]!.id).toBe("b");
    expect(strip.cards).toHaveLength(6);
    expect(strip.more).toBe(2);
    expect(finishedChip(strip.finished)).toBe("1 finished · c done");
    expect(finishedChip([])).toBeNull();
  });
  it("offers another computer only when one is online", () => {
    expect(spawnTargets(1).find((t) => t.target === "computer")).toMatchObject({ disabled: true });
    expect(spawnTargets(2).find((t) => t.target === "computer")).toMatchObject({ disabled: false });
  });
  it("spawn requests stay in the background and are idempotent by clientRequestId", () => {
    const ok = { target: "tab", harness: "claude", name: "docs", background: true, clientRequestId: "00000000-0000-4000-8000-000000000001" };
    expect(SpawnRequestSchema.safeParse(ok).success).toBe(true);
    expect(SpawnRequestSchema.safeParse({ ...ok, background: false }).success).toBe(false);
    expect(SpawnRequestSchema.safeParse({ ...ok, target: "split_right" }).success).toBe(false);
  });
});

import { decisionResultFromWs4, inboxItemFromWs4, revokeResultFromWs4, Ws4ApprovalSchema, Ws4InboxItemSchema } from "../../packages/contracts/src/mobile.js";

describe("WS-4 wire mapping (hamed/ws4-agents)", () => {
  const approval = {
    id: "11111111-1111-4111-8111-111111111111", nodeId: "n", workspaceId: "tws_1", tabId: "tt_1", harness: "codex", requestId: "r",
    sessionGeneration: "7", actionSummary: "Edit 3 files", actionDigest: "a".repeat(64),
    options: [{ decision: "allow_once", label: "Approve" }, { decision: "deny", label: "Deny" }],
    state: "pending", decision: null, decidedVia: null, decisionId: null, revision: 3,
    holdUntil: "2026-12-08T03:00:00.000Z", expiresAt: "2026-12-08T03:00:00.000Z", createdAt: "x", decidedAt: null, appliedAt: null,
  };
  const item = {
    id: "22222222-2222-4222-8222-222222222222", source: "approval", sourceRef: "x", kind: "approval", state: "open", revision: 1,
    title: "Approve 3 file changes", preview: null, harness: "codex", computerId: null,
    target: { kind: "approval", approvalId: approval.id, workspaceId: "tws_1", tabId: "tt_1" },
    actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null, createdAt: "2026-12-08T02:00:00.000Z", updatedAt: "x", seq: 1,
  };
  it("maps an open approval item with its approval onto a decidable row", () => {
    const row = inboxItemFromWs4(Ws4InboxItemSchema.parse(item), Ws4ApprovalSchema.parse(approval));
    expect(row).toMatchObject({ state: "needs_you", sessionRef: "tws_1:tt_1", approval: { approvalId: approval.id, revision: 3, sessionGeneration: "7", options: ["allow_once", "deny"], expiresAt: Date.parse(approval.holdUntil) } });
    expect(inboxItemFromWs4(Ws4InboxItemSchema.parse({ ...item, state: "resolved" }), null)).toBeNull();
    expect(inboxItemFromWs4(Ws4InboxItemSchema.parse(item), Ws4ApprovalSchema.parse({ ...approval, state: "applied" }))?.approval).toBeUndefined();
  });
  it("maps decision and revoke replies", () => {
    expect(decisionResultFromWs4(200, { approval: { ...approval, state: "decided", decision: "allow_once", decisionId: "dec_12345", revision: 4 }, replayed: true }, "allow_once")).toEqual({ outcome: "applied", revision: 4, replayed: true, decisionId: "dec_12345" });
    expect(decisionResultFromWs4(409, { error: "stale_approval", approval: { ...approval, state: "applied", decision: "deny", decidedVia: "Mac" } }, "allow_once")).toEqual({ outcome: "stale", decision: "deny", decidedVia: "Mac" });
    expect(revokeResultFromWs4(200, { approval })).toEqual({ outcome: "revoked" });
    expect(revokeResultFromWs4(409, { error: "conflict" })).toEqual({ outcome: "conflict" });
  });
});

import { sessionNodes } from "../../packages/contracts/src/mobile.js";

describe("session nodes from WS-4 GET /api/agents/nodes", () => {
  const wire = (id: string, over: Record<string, unknown>) => ({
    id, computerId: null, workspaceId: "tws_1", tabId: id, parentNodeId: null, spaceId: null, name: id, labels: {}, harness: "claude", template: null,
    placement: "tab", focus: false, lifetime: "outlive", state: "live", createdBy: "user", depth: 0, exitCode: null, agentStatus: null, statusMessage: null,
    revision: 1, createdAt: "2026-12-08T02:00:00.000Z", lastProgressAt: "x", ...over,
  });
  it("finds this tab's node and maps its children", () => {
    const result = sessionNodes([
      wire("parent", { tabId: "tt_p" }),
      wire("kid1", { parentNodeId: "parent", agentStatus: "blocked", statusMessage: "? approve push" }),
      wire("kid2", { parentNodeId: "parent", state: "finished", exitCode: 1 }),
      wire("other", { parentNodeId: "someone" }),
      "junk",
    ], "tws_1:tt_p", () => "Main computer");
    expect(result.nodeId).toBe("parent");
    expect(result.children.map((c) => [c.id, c.status, c.lastLine])).toEqual([["kid1", "needs_you", "? approve push"], ["kid2", "failed", undefined]]);
    expect(sessionNodes([], "tws_1:tt_p", () => "x")).toEqual({ nodeId: null, children: [] });
  });
});

import { rabbitRowFromWs6, sortRabbits, Ws6RabbitSchema } from "../../packages/contracts/src/mobile.js";

describe("rabbits on the phone (WS-6 wire)", () => {
  const meter = (blocking: boolean) => ({ value: blocking ? 0 : 80, blocking, asOf: "2026-12-08T02:00:00.000Z" });
  const wire = (over: Record<string, unknown> = {}) => Ws6RabbitSchema.parse({
    rabbitId: "rb_1", handle: "pixel", name: "Pixel", career: "Designer", isMatrixRabbit: false, scope: "personal", look: {},
    status: { state: "working", asOf: "2026-12-08T02:00:00.000Z" },
    home: { computerId: "alice:primary", label: "Main computer", kind: "matrix" },
    today: { kind: "usd", microUsd: 420_000, day: "2026-12-08" },
    needs: { information: meter(false), permissions: meter(true), budget: meter(false), access: meter(false) },
    revision: 3, createdAt: "x", updatedAt: "x", ...over,
  });
  it("maps status, cost and the blocking need", () => {
    expect(rabbitRowFromWs6("alice:primary", wire())).toMatchObject({ state: "working", stateWord: "Working", today: "$0.42 today", blockingNeed: "permissions", where: "Main computer" });
    expect(rabbitRowFromWs6("c", wire({ status: { state: "offline", asOf: "x", asleep: true }, today: { kind: "unknown" } }))).toMatchObject({ state: "asleep", stateWord: "Asleep", today: "—" });
    expect(rabbitRowFromWs6("c", wire({ today: { kind: "paid_through", account: "Claude Max" } })).today).toBe("Paid through Claude Max");
  });
  it("sorts needs-you first", () => {
    const rows = [rabbitRowFromWs6("c", wire({ name: "B" })), rabbitRowFromWs6("c", wire({ name: "A", status: { state: "needs_you", asOf: "x" } }))];
    expect(sortRabbits(rows).map((r) => r.name)).toEqual(["A", "B"]);
  });
});

import { askOutcome, captureFiledLabel, localStamp, Ws7AskResultSchema } from "../../packages/contracts/src/mobile.js";

describe("brain on the phone (WS-7 wire)", () => {
  const result = (over: Record<string, unknown>) => Ws7AskResultSchema.parse({ status: "answered", answer: "Tuesday", cited: [1], sources: [{ n: 1, itemId: "x", type: "note", title: "Ana", path: "People/Ana.md", excerpt: "…", occurredAt: "x" }], scope: {}, route: null, durationMs: 1, ...over });
  it("answers only with sources, and says why otherwise", () => {
    expect(askOutcome(result({}))).toEqual({ kind: "answer", text: "Tuesday" });
    expect(askOutcome(result({ sources: [] }))).toEqual({ kind: "notice", text: "Nothing in your brain answers that yet." });
    expect(askOutcome(result({ status: "no_sources", answer: null, sources: [] })).kind).toBe("notice");
    expect(askOutcome(result({ status: "no_route", answer: null })).text).toBe("No AI is set up to answer on this computer.");
  });
  it("names where a capture went and stamps local time", () => {
    expect(captureFiledLabel("Daily/2026-12-08.md")).toBe("Saved to today's note");
    expect(captureFiledLabel("People/Ana.md")).toBe("Saved to People/Ana");
    expect(localStamp(new Date(2026, 11, 8, 3, 5))).toEqual({ localDate: "2026-12-08", localTime: "03:05" });
  });
});

import { parseListings, storeHomeView } from "../../packages/contracts/src/mobile.js";

describe("store on the phone (WS-8 wire)", () => {
  const listing = (over: Record<string, unknown> = {}) => ({
    id: "matrix:notes", slug: "notes", kind: "app", name: "Notes", tagline: "Write things down", description: "A notes app", category: "work",
    icon: "x", creator: { name: "Matrix" }, firstParty: true, version: "1.0.0", rating: { average: 4.5, count: 2 }, installCount: 10,
    worksWith: [{ name: "Gmail" }, { name: "Calendar", optional: true }], highlights: ["Fast"], publishedAt: "x", updatedAt: "x", installed: false, ...over,
  });
  it("shows maker, rating and needed vs optional connections, with no price anywhere", () => {
    const [card] = parseListings([listing(), { junk: true }]);
    expect(card).toMatchObject({ maker: "Made by Matrix", rating: "4.5 · 2 ratings", needs: ["Gmail"], optional: ["Calendar"] });
    expect(JSON.stringify(card)).not.toMatch(/price|\$/i);
    expect(parseListings([listing({ rating: { average: 0, count: 0 }, firstParty: false, creator: { name: "Ana" } })])[0]).toMatchObject({ rating: "No ratings yet", maker: "Ana" });
  });
  it("keeps failing sections visible as errors and leaves hidden ones out", () => {
    const view = storeHomeView({ featured: listing(), sections: { topApps: { status: "ok", items: [listing()] }, newThisWeek: { status: "error" }, madeByMatrix: { status: "hidden" } }, forYouCandidates: [], asOf: "x", stale: true });
    expect(view.sections.map((s) => [s.id, s.state, s.items.length])).toEqual([["topApps", "ok", 1], ["newThisWeek", "error", 0]]);
    expect(view.featured?.name).toBe("Notes");
    expect(view.stale).toBe(true);
  });
});

describe("shared request limiter (Codex run 2 P1)", () => {
  it("never runs more than its limit, even when a new caller arrives as a slot frees", async () => {
    const { createRequestLimiter } = await import("../../packages/contracts/src/mobile.js");
    const run = createRequestLimiter(6);
    let active = 0;
    let peak = 0;
    const task = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
    };
    // Fill the six slots and queue one, then add a caller right as the first slot frees.
    const first = Array.from({ length: 7 }, () => run(task));
    await Promise.resolve();
    const late = run(task);
    await Promise.all([...first, late]);
    expect(peak).toBeLessThanOrEqual(6);
  });
});

describe("an approval that changed before the answer arrived (Codex run 2 P1)", () => {
  it("maps a 409 carrying a still-pending approval to 'changed', never 'already answered'", async () => {
    const { decisionResultFromWs4: map, viewForResult } = await import("../../packages/contracts/src/mobile.js");
    const pending = {
      id: "11111111-1111-4111-8111-111111111111", nodeId: "n", workspaceId: "w", tabId: "t", harness: "codex", requestId: "r",
      sessionGeneration: "2", actionSummary: "Edit", actionDigest: "a".repeat(64), options: [{ decision: "allow_once", label: "Approve" }],
      state: "pending", decision: null, decidedVia: null, decisionId: null, revision: 6,
      holdUntil: new Date(Date.now() + 60_000).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString(), decidedAt: null, appliedAt: null,
    };
    const result = map(409, { error: "stale_approval", approval: pending }, "allow_once");
    expect(result).toEqual({ outcome: "changed" });
    expect(viewForResult("allow_once", result)).toEqual({ phase: "changed" });
  });
});

describe("snoozed items that are due (Codex run 3 P1)", () => {
  it("counts an open item and a due snooze as waiting, never a future snooze or a resolved one", async () => {
    const { isWaitingWs4Item } = await import("../../packages/contracts/src/mobile.js");
    const now = Date.parse("2026-12-08T12:00:00.000Z");
    expect(isWaitingWs4Item({ state: "open", snoozedUntil: null }, now)).toBe(true);
    expect(isWaitingWs4Item({ state: "snoozed", snoozedUntil: "2026-12-08T11:59:00.000Z" }, now)).toBe(true);
    expect(isWaitingWs4Item({ state: "snoozed", snoozedUntil: "2026-12-08T12:30:00.000Z" }, now)).toBe(false);
    expect(isWaitingWs4Item({ state: "resolved", snoozedUntil: null }, now)).toBe(false);
  });
});
