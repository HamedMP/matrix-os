import { PROVISION_START_MESSAGES, type JourneyFetchResult, type MobileJourneyState } from "../lib/journey";
import { canDeleteAccountFrom, journeyScreen } from "../lib/journey-screen";

function ok(journey: Partial<MobileJourneyState>): JourneyFetchResult {
  return {
    status: "ok",
    journey: { phase: "plan_required", detail: "detail", nextAction: { kind: "open_plans" }, ...journey } as MobileJourneyState,
  };
}

const freeStart = ok({ phase: "install_choices_required", nextAction: { kind: "start_provision" } });
const retryable = ok({ phase: "provisioning_failed", failure: { retryable: true, attempt: 1 } });
const store = { setupError: null, planLinks: false };
const provisioning = (stage: string) =>
  ok({ phase: "provisioning", nextAction: { kind: "wait" }, progress: { stage, startedAt: "2026-12-01T00:00:00.000Z" } });

describe("journeyScreen", () => {
  it.each([
    ["an expired session", { status: "unauthorized" } as JourneyFetchResult, "sign-in-again"],
    ["a session without an account", ok({ phase: "account_required" }), "sign-in-again"],
    ["no connection", { status: "unreachable" } as JourneyFetchResult, "unreachable"],
    ["an answer this build does not know", { status: "unrecognized" } as JourneyFetchResult, "unknown-state"],
    ["a free start", freeStart, "set-up"],
    ["a paid account that still needs its install choices", ok({ phase: "install_choices_required", nextAction: { kind: "choose_default_installs" } }), "finish-on-web"],
    ["a build", ok({ phase: "provisioning", nextAction: { kind: "wait" } }), "building"],
    ["a failed build that can be retried", retryable, "setup-failed"],
    ["a failed build that cannot", ok({ phase: "provisioning_failed", failure: { retryable: false, attempt: 3 } }), "needs-attention"],
    ["a payment that is settling", ok({ phase: "payment_settling", settling: { since: "x", delayed: false } }), "settling"],
    ["a payment that is late", ok({ phase: "payment_settling", settling: { since: "x", delayed: true } }), "settling-delayed"],
    ["a computer being opened", ok({ phase: "first_run" }), "connecting"],
    ["a ready computer", ok({ phase: "ready" }), "connecting"],
  ])("shows %s as %s", (_name, result, kind) => {
    expect(journeyScreen(result, store).kind).toBe(kind);
  });

  // The platform sends `finalizing` only for a computer that already exists:
  // one that is paused, waking or recovering.
  it("says an existing computer is starting, not being built", () => {
    expect(journeyScreen(provisioning("finalizing"), store)).toEqual({ kind: "starting" });
  });

  it.each(["creating_server", "booting", "registering", "a_later_stage"])("keeps the building screen at stage %s", (stage) => {
    expect(journeyScreen(provisioning(stage), store)).toEqual({ kind: "building" });
  });

  it("says free computers need an invite only when the platform says so", () => {
    expect(journeyScreen(ok({ phase: "plan_required", freePlan: { status: "invite_required" } }), store).kind).toBe(
      "invite-only",
    );
    expect(journeyScreen(ok({ phase: "plan_required" }), store).kind).toBe("no-plan");
  });

  it("offers plans only where the build may link to them", () => {
    const planRequired = ok({ phase: "plan_required", nextAction: { kind: "open_plans", url: "https://app.matrix-os.com/?plans=1" } });

    expect(journeyScreen(planRequired, { setupError: null, planLinks: true })).toEqual({
      kind: "choose-plan",
      plansUrl: "https://app.matrix-os.com/?plans=1",
    });
    expect(journeyScreen(planRequired, store)).toEqual({ kind: "no-plan" });
  });

  it.each([
    ["a free start", freeStart],
    ["a retry", retryable],
  ])("says free computers are at capacity when %s was refused as full", (_name, result) => {
    expect(journeyScreen(result, { setupError: PROVISION_START_MESSAGES.capacityFull, planLinks: false }).kind).toBe("capacity");
  });

  it("keeps the set-up screen and its reason for any other refusal", () => {
    expect(journeyScreen(freeStart, { setupError: PROVISION_START_MESSAGES.throttled, planLinks: false })).toEqual({
      kind: "set-up",
      error: PROVISION_START_MESSAGES.throttled,
    });
    expect(journeyScreen(retryable, { setupError: PROVISION_START_MESSAGES.throttled, planLinks: false })).toEqual({
      kind: "setup-failed",
      error: PROVISION_START_MESSAGES.throttled,
    });
  });

  describe("an App Store plan with no computer yet (spec 2796)", () => {
    const paid = { setupError: null, planLinks: false, paidPlan: true };
    const chooseRegion = ok({ phase: "install_choices_required", nextAction: { kind: "choose_region" } });

    it("asks where the computer runs when the plan reached the server without a region (6.1's region step)", () => {
      expect(journeyScreen(chooseRegion, paid)).toEqual({ kind: "choose-region" });
      expect(journeyScreen(chooseRegion, store)).toEqual({ kind: "choose-region" });
    });

    it("sets up the paid computer, never the free one, when the start is the plan's", () => {
      expect(journeyScreen(freeStart, paid)).toEqual({ kind: "set-up", paid: true });
      expect(journeyScreen(freeStart, store)).toEqual({ kind: "set-up" });
    });

    it("says nothing about free computers being full to someone who paid", () => {
      expect(journeyScreen(freeStart, { ...paid, setupError: PROVISION_START_MESSAGES.capacityFull })).toEqual({
        kind: "set-up",
        paid: true,
        error: PROVISION_START_MESSAGES.unavailable,
      });
      expect(journeyScreen(freeStart, { ...paid, setupError: PROVISION_START_MESSAGES.throttled })).toEqual({
        kind: "set-up",
        paid: true,
        error: PROVISION_START_MESSAGES.throttled,
      });
    });
  });

  it("offers deletion only once the account is known", () => {
    expect(canDeleteAccountFrom(freeStart)).toBe(true);
    expect(canDeleteAccountFrom({ status: "unrecognized" })).toBe(true);
    expect(canDeleteAccountFrom({ status: "unreachable" })).toBe(false);
    expect(canDeleteAccountFrom({ status: "unauthorized" })).toBe(false);
    expect(canDeleteAccountFrom(ok({ phase: "account_required" }))).toBe(false);
  });
});
