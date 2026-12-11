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
