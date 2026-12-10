import { describe, expect, it } from "vitest";

import { browserDecisionButtons, browserRunView, browserStepText, MobileBrowserRunSchema, sortBrowserRuns } from "../../packages/contracts/src/mobile.js";

const RUN = MobileBrowserRunSchema.parse({
  runId: "run_1", computerId: "a:primary", computerName: "Main computer", actor: { kind: "agent", harness: "codex" }, actorLabel: "codex", windowId: "w_1",
  state: "waiting_approval", phase: "paused", title: "Book the cheapest fare", url: "https://united.com/checkout", lastStep: "Filled passenger details", stepCount: 14,
  queue: null, reason: null, result: null, revision: 3, startedAt: "2026-12-09T12:00:00.000Z", endedAt: null,
  approval: {
    approvalId: "ba_1", riskClass: "purchase", title: "codex wants to buy a ticket", why: "Cheapest refundable fare", origin: "united.com",
    amountMinor: 41_230, currency: "USD", expiresAt: "2026-12-09T12:10:00.000Z", page: "Checkout",
    fields: [{ label: "Name", value: "Hamed Example" }, { label: "Card", value: null }],
  },
});

describe("M16 browser runs on phones (Figma M16.1 3287:213395, M16.2 3288:213497, M16.6 3289:213777)", () => {
  it("says what the run is doing", () => {
    expect(browserRunView(RUN)).toMatchObject({
      title: "Book the cheapest fare",
      subtitle: "codex · Main computer · 14 steps",
      status: "Needs you",
      lastStep: "Filled passenger details",
      canTakeControl: true,
      canHandBack: false,
      canStop: true,
    });
  });

  it("shows the risky step with its amount, page and hidden fields", () => {
    const view = browserRunView(RUN);
    expect(view.approval).toEqual({
      approvalId: "ba_1",
      title: "codex wants to buy a ticket",
      where: "Checkout · united.com",
      amount: "$412.30",
      why: "Cheapest refundable fare",
      fields: [{ label: "Name", value: "Hamed Example" }, { label: "Card", value: "hidden" }],
    });
  });

  it("never offers a chat-wide grant for a purchase", () => {
    expect(browserDecisionButtons("purchase").map((b) => b.label)).toEqual(["Allow once", "Not now", "Stop the run"]);
    expect(browserDecisionButtons("submit").map((b) => b.label)).toEqual(["Allow once", "Allow in this chat", "Not now", "Stop the run"]);
  });

  it("shows the result when the run is done, and why when it stopped", () => {
    expect(browserRunView({ ...RUN, state: "done", approval: null, result: { summary: "Held the fare", url: null, headline: "Fare held · United 1528", detail: "Confirmation HX42QZ" } }).result).toEqual({ headline: "Fare held · United 1528", detail: "Confirmation HX42QZ", summary: "Held the fare" });
    expect(browserRunView({ ...RUN, state: "stopped", approval: null, reason: "You stopped it." })).toMatchObject({ status: "Stopped", reason: "You stopped it.", canStop: false });
  });
});

describe("M16 runs list", () => {
  it("puts runs that need you first, then running, then finished, newest first", () => {
    const run = (runId: string, state: string, startedAt: string) => ({ ...RUN, runId, state, startedAt, approval: null }) as never;
    const sorted = sortBrowserRuns([run("a", "done", "2026-12-09T12:05:00.000Z"), run("b", "browsing", "2026-12-09T12:01:00.000Z"), run("c", "waiting_approval", "2026-12-09T11:00:00.000Z"), run("d", "browsing", "2026-12-09T12:03:00.000Z")]);
    expect(sorted.map((r) => r.runId)).toEqual(["c", "d", "b", "a"]);
    expect(browserStepText({ seq: 1, verb: "Type", targetLabel: "hidden", state: "done" })).toBe("Type hidden");
  });
});
