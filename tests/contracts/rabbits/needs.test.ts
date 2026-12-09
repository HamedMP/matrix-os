import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BotBlockedReasonSchema } from "../../../packages/contracts/src/bots/tasks.js";
import {
  BLOCKED_REASON_NEED, RabbitNeedsSchema, deriveRabbitNeeds, rabbitNeedsBar, type RabbitNeedsInput,
} from "../../../packages/contracts/src/rabbits/index.js";

const now = new Date("2026-12-08T09:00:00.000Z");
const quiet: RabbitNeedsInput = {
  now, pendingQuestions: { blocking: 0, nonBlocking: 0 }, pendingApprovals: 0, pendingAccountRequests: 0, grantsExpiringWithin24h: 0,
  blockedReasons: [], spentTodayMicroUsd: null, dailyBudgetMicroUsd: null, inventory: { usable: 0, total: 0 }, homeOfflineWithQueuedWork: false,
};

describe("deriveRabbitNeeds (spec table)", () => {
  it("scores Information from open questions and blocks on a blocking question", () => {
    expect(deriveRabbitNeeds({ ...quiet, pendingQuestions: { blocking: 0, nonBlocking: 2 } }).information).toMatchObject({ value: 70, blocking: false });
    expect(deriveRabbitNeeds({ ...quiet, pendingQuestions: { blocking: 1, nonBlocking: 0 } }).information).toMatchObject({ value: 10, blocking: true });
    expect(deriveRabbitNeeds({ ...quiet, pendingQuestions: { blocking: 3, nonBlocking: 1 } }).information.value).toBe(0);
  });

  it("scores Permissions from grants expiring in 24 h and blocks on approvals or revoked grants", () => {
    expect(deriveRabbitNeeds({ ...quiet, grantsExpiringWithin24h: 2 }).permissions).toMatchObject({ value: 60, blocking: false });
    expect(deriveRabbitNeeds({ ...quiet, pendingApprovals: 1 }).permissions).toMatchObject({ value: 10, blocking: true });
    expect(deriveRabbitNeeds({ ...quiet, blockedReasons: ["policy_denied"] }).permissions.blocking).toBe(true);
  });

  it("reads No daily limit or Not measured yet instead of inventing a Budget", () => {
    expect(deriveRabbitNeeds(quiet).budget).toMatchObject({ value: null, note: "no_daily_limit" });
    expect(deriveRabbitNeeds({ ...quiet, dailyBudgetMicroUsd: 5_000_000 }).budget).toMatchObject({ value: null, note: "not_measured" });
    expect(deriveRabbitNeeds({ ...quiet, dailyBudgetMicroUsd: 5_000_000, spentTodayMicroUsd: 3_250_000 }).budget).toMatchObject({ value: 35, blocking: false });
    expect(deriveRabbitNeeds({ ...quiet, dailyBudgetMicroUsd: 5_000_000, spentTodayMicroUsd: 0, blockedReasons: ["budget_exhausted"] }).budget).toMatchObject({ value: 10, blocking: true });
  });

  it("scores Access from usable inventory, null when empty, and blocks on access problems", () => {
    expect(deriveRabbitNeeds(quiet).access).toMatchObject({ value: null, note: "nothing_connected" });
    expect(deriveRabbitNeeds({ ...quiet, inventory: { usable: 3, total: 4 } }).access).toMatchObject({ value: 75, blocking: false });
    expect(deriveRabbitNeeds({ ...quiet, pendingAccountRequests: 1 }).access.blocking).toBe(true);
    expect(deriveRabbitNeeds({ ...quiet, homeOfflineWithQueuedWork: true }).access.blocking).toBe(true);
  });

  it("maps every blocked reason to exactly one outcome, deadline_reached to retry_task", () => {
    expect(Object.keys(BLOCKED_REASON_NEED).sort()).toEqual([...BotBlockedReasonSchema.options].sort());
    expect(BLOCKED_REASON_NEED.deadline_reached).toBe("retry_task");
    const deadline = deriveRabbitNeeds({ ...quiet, blockedReasons: ["deadline_reached"] });
    expect(Object.values(deadline).some((meter) => meter.blocking)).toBe(false);
  });

  it("always yields schema-valid meters; a blocking meter never shows above 10", () => {
    const reason = fc.constantFrom(...BotBlockedReasonSchema.options);
    fc.assert(fc.property(fc.record({
      blocking: fc.nat(5), nonBlocking: fc.nat(5), approvals: fc.nat(2), accounts: fc.nat(2), expiring: fc.nat(8), reasons: fc.array(reason, { maxLength: 4 }),
      spent: fc.option(fc.nat(20_000_000), { nil: null }), budget: fc.option(fc.integer({ min: 0, max: 40 }).map((n) => n * 500_000), { nil: null }),
      usable: fc.nat(10), extra: fc.nat(10), offline: fc.boolean(),
    }), (value) => {
      const needs = deriveRabbitNeeds({ now, pendingQuestions: { blocking: value.blocking, nonBlocking: value.nonBlocking }, pendingApprovals: value.approvals,
        pendingAccountRequests: value.accounts, grantsExpiringWithin24h: value.expiring, blockedReasons: value.reasons, spentTodayMicroUsd: value.spent,
        dailyBudgetMicroUsd: value.budget, inventory: { usable: value.usable, total: value.usable + value.extra }, homeOfflineWithQueuedWork: value.offline });
      expect(RabbitNeedsSchema.parse(needs)).toEqual(needs);
      for (const meter of Object.values(needs)) if (meter.blocking && meter.value !== null) expect(meter.value).toBeLessThanOrEqual(10);
    }));
  });

  it("puts the lowest meter on the card, blocking first, and nothing when no meter has a value", () => {
    expect(rabbitNeedsBar(deriveRabbitNeeds(quiet))).toMatchObject({ kind: "information", value: 100 });
    const needs = deriveRabbitNeeds({ ...quiet, pendingQuestions: { blocking: 0, nonBlocking: 3 }, pendingApprovals: 1 });
    expect(rabbitNeedsBar(needs)).toEqual({ kind: "permissions", value: 10, blocking: true });
  });
});
