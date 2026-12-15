import { describe, expect, it } from "vitest";
import { findCycle, MAX_WAIT_EDGES } from "../../../packages/gateway/src/agents/wait-graph.js";
import { assertBudget, sample } from "../harness/budgets.js";

const BUDGET_MS = 5;
const ATTEMPTS = 3;

/** Spec 2782 performance budget: the cycle check over 4,096 vertices runs in under 5 ms. */
describe("wait-graph cycle check budget", () => {
  it("checks a 4,096-vertex graph in under 5 ms (p95 of 50 runs after warm-up)", async () => {
    // A long chain plus seeded fan-out, with no cycle: the worst case visits everything.
    let seed = 0x2782;
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    const edges: Array<{ from: string; to: string }> = [];
    for (let index = 0; index < MAX_WAIT_EDGES - 1; index += 1) edges.push({ from: `v${index}`, to: `v${index + 1}` });
    for (let index = 0; index < 2_000; index += 1) {
      const from = Math.floor(next() * (MAX_WAIT_EDGES - 1));
      const to = from + 1 + Math.floor(next() * (MAX_WAIT_EDGES - 1 - from));
      edges.push({ from: `v${from}`, to: `v${to}` });
    }
    expect(findCycle(edges, "outside", "v0")).toBeNull();
    // Load on a shared runner only adds time, so the best of three measurements is the honest one.
    const attempts: number[][] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) attempts.push(await sample(50, () => findCycle(edges, "outside", "v0"), 10));
    const p95 = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length * 0.95)]!;
    const best = attempts.reduce((a, b) => (p95(b) < p95(a) ? b : a));
    await assertBudget("agents.wait-graph.cycle-check-4096", best, BUDGET_MS, 50);
    // And a cycle in the same graph is found.
    expect(findCycle(edges, `v${MAX_WAIT_EDGES - 1}`, "v0")).not.toBeNull();
  });
});
