import type { Budget, Budgets } from "@matrix-os/contracts/ai-accounts";
import { describe, expect, it } from "vitest";
import { forecastChart, scopeIdFor, verdict, withBudget } from "./budgets";

const fmt = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;
const owner: Budget = { scope: "owner", scopeId: "owner", label: "All usage", capMicroUsd: 3_000_000_000, onCap: "switch" };
const base: Budgets = {
  period: "2026-12",
  budgets: [{ ...owner, spentMicroUsd: 2_422_000_000, reached: [80] }],
  spentMicroUsd: 2_422_000_000,
  forecastMicroUsd: 2_890_000_000,
  daily: [{ day: "2026-12-01", cumulativeMicroUsd: 1_000_000_000 }, { day: "2026-12-09", cumulativeMicroUsd: 2_422_000_000 }],
  revision: 3,
  observedAt: "2026-12-09T22:00:00.000Z",
};

// The owner sees spend so far as a line and where the month ends as a dashed line to the last day.
describe("forecastChart", () => {
  it("fills the month with actual spend, then a dashed tail to the forecast", () => {
    const chart = forecastChart(base);
    expect(chart.days).toBe(31);
    expect(chart.values[0]).toBe(1000);
    expect(chart.values[8]).toBe(2422);
    expect(chart.dashedFrom).toBe(8);
    expect(chart.values[30]).toBeCloseTo(2890);
  });

  it("has no tail without a forecast", () => {
    expect(forecastChart({ ...base, forecastMicroUsd: null }).dashedFrom).toBeNull();
  });
});

describe("verdict", () => {
  it("is on track under the cap and warns when the forecast passes it", () => {
    expect(verdict(base, fmt)).toEqual({ tone: "info", text: "On track to $2,890 by Dec 31" });
    expect(verdict({ ...base, forecastMicroUsd: 3_400_000_000 }, fmt)?.tone).toBe("needs-you");
    expect(verdict({ ...base, spentMicroUsd: 3_100_000_000 }, fmt)?.tone).toBe("failed");
    expect(verdict({ ...base, forecastMicroUsd: null }, fmt)).toBeNull();
  });
});

// Editing one cap keeps the others and their order; the gateway replaces the whole list.
describe("withBudget", () => {
  const codex: Budget = { scope: "agent", scopeId: "codex", label: "Codex", capMicroUsd: 1_500_000_000, onCap: "switch" };
  it("adds, changes in place and removes", () => {
    expect(withBudget([owner], codex, null).map((budget) => budget.scopeId)).toEqual(["owner", "codex"]);
    expect(withBudget([owner, codex], { ...owner, capMicroUsd: 1 }, owner)[0]!.capMicroUsd).toBe(1);
    expect(withBudget([owner, codex], null, owner).map((budget) => budget.scopeId)).toEqual(["codex"]);
  });
  it("drops status fields the write refuses", () => {
    const [written] = withBudget([{ ...owner, spentMicroUsd: 5, reached: [] } as Budget], null, null);
    expect(Object.keys(written!).sort()).toEqual(["capMicroUsd", "label", "onCap", "scope", "scopeId"]);
  });
});

describe("scopeIdFor", () => {
  it("makes a safe id from a project name", () => {
    expect(scopeIdFor("Matrix OS")).toBe("matrix-os");
    expect(scopeIdFor("  ")).toBe("project");
  });
});
