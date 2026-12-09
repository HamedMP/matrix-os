import { describe, expect, it } from "vitest";
import {
  BrowserAgentAccessListResponseSchema, BrowserAgentAccessSetRequestSchema, BrowserAgentModeSetRequestSchema, BrowserDecideRequestSchema,
  BrowserPreapprovalRevokeRequestSchema, BrowserRunEventSchema, BrowserRunSchema, BrowserRunsListRequestSchema,
  BrowserRunStepSchema, BrowserViewClientFrameSchema, RoutineBrowserPreapprovalSchema, browserDecisionsFor,
} from "@matrix-os/contracts/browser-runs";

const at = "2026-12-09T10:00:00.000Z";
const run = {
  runId: "run_1", computerId: "computer:primary", computerName: "Main computer",
  actor: { kind: "chat_agent", chatId: "chat_1", turnId: "turn_1", harness: "codex" }, actorLabel: "codex",
  windowId: "w1", state: "waiting_approval", phase: "paused", title: "Browsing united.com", url: "https://united.com/", lastStep: "Click Select",
  stepCount: 6, queue: null,
  approval: { approvalId: "apr_1", riskClass: "purchase", title: "Pixel wants to buy 1 ticket", why: null, origin: "united.com", amountMinor: 41230, currency: "USD", expiresAt: at },
  reason: null, result: null, revision: 3, startedAt: at, endedAt: null,
};

describe("browser-runs contracts", () => {
  it("accepts a run waiting on a purchase approval and rejects unknown fields", () => {
    expect(BrowserRunSchema.parse(run).approval?.amountMinor).toBe(41230);
    // Fault: a renderer-only field leaks into the wire shape.
    expect(BrowserRunSchema.safeParse({ ...run, debug: true }).success).toBe(false);
    // Fault: an actor kind the broker never produces.
    expect(BrowserRunSchema.safeParse({ ...run, actor: { kind: "robot" } }).success).toBe(false);
  });

  it("caps steps at 500 per run and list pages at 100", () => {
    const step = { runId: "run_1", seq: 500, verb: "Click", targetLabel: "hidden", state: "hidden", riskClass: null, decisionRef: null, thumbRef: null, durationMs: null, at };
    expect(BrowserRunStepSchema.safeParse(step).success).toBe(true);
    expect(BrowserRunStepSchema.safeParse({ ...step, seq: 501 }).success).toBe(false);
    expect(BrowserRunsListRequestSchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(BrowserRunsListRequestSchema.parse({}).limit).toBe(50);
  });

  // Fault: "Approve for this chat" offered on a purchase, so one tap authorizes every later purchase.
  it("never offers a chat-wide grant for purchase, delete or unknown steps", () => {
    expect(browserDecisionsFor("purchase")).not.toContain("allow_in_chat");
    expect(browserDecisionsFor("delete")).not.toContain("allow_in_chat");
    expect(browserDecisionsFor("submit")).toContain("allow_in_chat");
    expect(BrowserDecideRequestSchema.safeParse({ runId: "run_1", approvalId: "apr_1", decision: "allow_once", via: "studio" }).success).toBe(true);
  });

  it("bounds live-view input frames and rejects keys outside the allowlist", () => {
    expect(BrowserViewClientFrameSchema.safeParse({ t: "tap", seq: 1, x: 0.5, y: 1 }).success).toBe(true);
    expect(BrowserViewClientFrameSchema.safeParse({ t: "tap", seq: 1, x: 1.5, y: 0 }).success).toBe(false);
    expect(BrowserViewClientFrameSchema.safeParse({ t: "scroll", seq: 1, x: 0, y: 0, dx: 0, dy: 2001 }).success).toBe(false);
    expect(BrowserViewClientFrameSchema.safeParse({ t: "key", key: "F12" }).success).toBe(false);
    expect(BrowserViewClientFrameSchema.safeParse({ t: "text", text: "x".repeat(257) }).success).toBe(false);
  });

  it("carries approval fields with hidden values, the result panel and the Settings list (84.2, 84.6, 84.16)", () => {
    const approval = { ...run.approval, page: "Booking details", fields: [{ label: "Email", value: null }, { label: "Seat", value: "14C", mono: true }] };
    expect(BrowserRunSchema.parse({ ...run, approval }).approval?.fields?.[0]?.value).toBeNull();
    // Fault: an unbounded field list lets a page flood the approval card.
    expect(BrowserRunSchema.safeParse({ ...run, approval: { ...approval, fields: Array.from({ length: 9 }, () => ({ label: "x", value: "y" })) } }).success).toBe(false);
    const result = { summary: "Held", url: null, headline: "Fare held", atStep: 14, touched: [{ origin: "united.com", did: "submitted 1 form" }] };
    expect(BrowserRunSchema.safeParse({ ...run, state: "done", result }).success).toBe(true);
    const row = { computerId: "c", state: "allowed", mode: "risky", windowsInUse: 1, windowCap: 4, signedInSites: [], revision: 2, computerName: "build-server", computerKind: "Builder", queued: 0, online: true };
    expect(BrowserAgentAccessListResponseSchema.safeParse({ computers: [row], mode: "risky" }).success).toBe(true);
    expect(BrowserAgentModeSetRequestSchema.safeParse({ mode: "always" }).success).toBe(false);
    expect(BrowserPreapprovalRevokeRequestSchema.safeParse({ rabbitId: "r1", routineId: "../x" }).success).toBe(false);
  });

  it("parses stream events, access writes and routine pre-approvals", () => {
    expect(BrowserRunEventSchema.parse({ type: "browser.queue", computerId: "computer:primary", depth: 2 }).type).toBe("browser.queue");
    expect(BrowserAgentAccessSetRequestSchema.safeParse({ computerId: "c", state: "unset", mode: "risky", baseRevision: 0 }).success).toBe(false);
    const pre = { id: "p1", rabbitId: "r1", routineId: "rt1", routineRevision: 2, origin: "concur.com", actionClass: "submit", createdAt: at, revokedAt: null };
    expect(RoutineBrowserPreapprovalSchema.safeParse(pre).success).toBe(true);
    // Fault: a sign-in pre-approved, so a routine types credentials unattended.
    expect(RoutineBrowserPreapprovalSchema.safeParse({ ...pre, actionClass: "sign_in" }).success).toBe(false);
  });
});
