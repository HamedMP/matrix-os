import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BudgetsUpdateSchema, forecastMonthEnd, reachedThresholds } from "@matrix-os/contracts/ai-accounts";

// Spec 2792 LC-20. Faults caught: a forecast below what was already spent,
// "on track" with no spend, thresholds firing out of order, an owner cap on
// a project id.
const dayArb = fc.integer({ min: 1, max: 28 });
describe("forecastMonthEnd", () => {
  it("never forecasts below spend so far, and is linear on the trailing 7 days", () => {
    fc.assert(fc.property(dayArb, fc.array(fc.nat(50_000_000), { minLength: 1, maxLength: 28 }), (today, values) => {
      const days = values.slice(0, today).map((microUsd, index) => ({ day: `2026-02-${String(index + 1).padStart(2, "0")}`, microUsd }));
      const result = forecastMonthEnd({ daily: days, today: `2026-02-${String(today).padStart(2, "0")}` });
      const spent = days.reduce((sum, day) => sum + day.microUsd, 0);
      expect(result.spentMicroUsd).toBe(spent);
      if (spent === 0) expect(result.forecastMicroUsd).toBeNull();
      else expect(result.forecastMicroUsd!).toBeGreaterThanOrEqual(spent);
    }));
    expect(forecastMonthEnd({ daily: Array.from({ length: 7 }, (_, i) => ({ day: `2026-12-0${i + 1}`, microUsd: 1_000_000 })), today: "2026-12-07" }))
      .toEqual({ spentMicroUsd: 7_000_000, forecastMicroUsd: 31_000_000 });
  });
});

describe("reachedThresholds", () => {
  it("reaches 80 before 100, and nothing for unknown spend", () => {
    fc.assert(fc.property(fc.nat(10_000_000), fc.integer({ min: 1, max: 10_000_000 }), (spent, cap) => {
      const reached = reachedThresholds(spent, cap);
      if (reached.includes(100)) expect(reached).toContain(80);
      expect(reached.includes(80)).toBe(spent * 100 >= cap * 80);
    }));
    expect(reachedThresholds(null, 100)).toEqual([]);
  });
});

describe("BudgetsUpdateSchema", () => {
  it("ties the owner scope to the owner id and refuses duplicates", () => {
    const owner = { scope: "owner", scopeId: "owner", label: "All", capMicroUsd: 1, onCap: "ask" };
    expect(BudgetsUpdateSchema.safeParse({ budgets: [owner], baseRevision: 0 }).success).toBe(true);
    expect(BudgetsUpdateSchema.safeParse({ budgets: [{ ...owner, scopeId: "p1" }], baseRevision: 0 }).success).toBe(false);
    expect(BudgetsUpdateSchema.safeParse({ budgets: [owner, owner], baseRevision: 0 }).success).toBe(false);
  });
});
