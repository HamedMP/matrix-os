// Outcome: perf lanes fail loudly instead of passing on nothing. Faults detected: a budget test that
// measured zero samples reporting green; p95 computed wrongly so a regression slips through.
import { describe, expect, it } from "vitest";
import { assertBudget, percentile, sample } from "../perf/harness/budgets";
import { buildSessionTree, type TreeComputer } from "@matrix-os/ui/studio/model";

describe("perf harness", () => {
  it("refuses a vacuous pass", async () => {
    await expect(assertBudget("empty", [], 100)).rejects.toThrow(/no vacuous pass/);
  });

  it("computes p95 by nearest rank and fails over budget", async () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(samples, 95)).toBe(95);
    await expect(assertBudget("slow", samples, 90)).rejects.toThrow(/over the 90 ms budget/);
    await expect(assertBudget("ok", samples, 95)).resolves.toMatchObject({ pass: true, count: 100 });
  });

  it("the sidebar model for 85 computers × 120 sessions builds within one frame budget", async () => {
    const computers: TreeComputer[] = Array.from({ length: 85 }, (_, c) => ({
      id: `computer:c${c}`, label: `c${c}`, kind: "matrix", connection: "connected",
      projects: [{ id: "p", name: "p", sessions: Array.from({ length: 120 }, (_, s) => ({ id: `s${s}`, title: `s${s}`, kind: "terminal" as const, status: "idle" as const })) }],
    }));
    const samples = await sample(20, () => buildSessionTree({ computers, selection: "all" }));
    await assertBudget("studio.sidebar-model.10k", samples, 50);
  });
});
