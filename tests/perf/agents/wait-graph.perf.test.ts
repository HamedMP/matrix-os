import { describe, expect, it } from "vitest";
import { findCycle, MAX_WAIT_EDGES } from "../../../packages/gateway/src/agents/wait-graph.js";

/** Spec 2782 performance budget: the cycle check over 4,096 vertices runs in under 5 ms. */
describe("wait-graph cycle check budget", () => {
  it("checks a 4,096-vertex graph in under 5 ms (p95 of 50 runs after warm-up)", () => {
    // A long chain plus random fan-out, with no cycle: the worst case visits everything.
    const edges: Array<{ from: string; to: string }> = [];
    for (let index = 0; index < MAX_WAIT_EDGES - 1; index += 1) edges.push({ from: `v${index}`, to: `v${index + 1}` });
    for (let index = 0; index < 2_000; index += 1) {
      const from = Math.floor(Math.random() * (MAX_WAIT_EDGES - 1));
      const to = from + 1 + Math.floor(Math.random() * (MAX_WAIT_EDGES - 1 - from));
      edges.push({ from: `v${from}`, to: `v${to}` });
    }
    for (let warm = 0; warm < 10; warm += 1) findCycle(edges, "w", "v0");
    const samples: number[] = [];
    for (let run = 0; run < 50; run += 1) {
      const started = performance.now();
      expect(findCycle(edges, "outside", "v0")).toBeNull();
      samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.floor(samples.length * 0.95)]!;
    expect(samples.length).toBe(50);
    expect(p95).toBeLessThan(5);
    // And a cycle in the same graph is found.
    expect(findCycle(edges, `v${MAX_WAIT_EDGES - 1}`, "v0")).not.toBeNull();
  });
});
