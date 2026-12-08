import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_OPEN_WAITS, WaitCapacityError, WaitCycleError, WaitGraph } from "../../packages/gateway/src/terminal/wait-graph.js";

describe("terminal wait graph", () => {
  it("a wait that would close a cycle is refused with the cycle", () => {
    const graph = new WaitGraph();
    graph.begin("a", ["b"]);
    graph.begin("b", ["c"]);
    try {
      graph.begin("c", ["a"]);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(WaitCycleError);
      expect((error as WaitCycleError).cycle).toEqual(["c", "a", "b", "c"]);
    }
    expect(() => graph.begin("x", ["x"])).toThrow(WaitCycleError);
  });

  // Fault detected (review of #4093): a children wait kept its first edges while it
  // watched a new child, so the child could wait on its parent with no wait_cycle.
  it("a wait that gains a target re-checks cycles and keeps its edges in sync", () => {
    const graph = new WaitGraph();
    const parent = graph.begin("a", ["b"]);
    const child = graph.begin("c", ["a"]);
    try {
      parent.update(["b", "c"]);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(WaitCycleError);
      expect((error as WaitCycleError).cycle).toEqual(["a", "c", "a"]);
    }
    child.release();
    parent.update(["b", "c"]);
    expect(graph.size.edges).toBe(2);
    expect(() => graph.begin("c", ["a"])).toThrow(WaitCycleError);
    parent.update(["b"]);
    expect(() => graph.begin("c", ["a"])).not.toThrow();
  });

  it("released waits no longer block", () => {
    const graph = new WaitGraph();
    const wait = graph.begin("a", ["b"]);
    wait.release();
    expect(() => graph.begin("b", ["a"])).not.toThrow();
  });

  it(`the ${MAX_OPEN_WAITS + 1}th open wait is refused; shutdown clears every wait`, () => {
    const graph = new WaitGraph();
    for (let i = 0; i < MAX_OPEN_WAITS; i += 1) graph.begin(`w${i}`, [`t${i}`]);
    expect(() => graph.begin("one-more", ["t"])).toThrow(WaitCapacityError);
    graph.clear();
    expect(graph.size.waits).toBe(0);
  });

  it("the open waits never contain a cycle, whatever is attempted", () => {
    const node = fc.constantFrom("a", "b", "c", "d", "e");
    fc.assert(fc.property(fc.array(fc.record({ waiter: node, targets: fc.array(node, { minLength: 1, maxLength: 3 }), release: fc.boolean() }), { maxLength: 40 }), (steps) => {
      const graph = new WaitGraph();
      const open: Array<{ waiter: string; targets: string[]; handle: { release(): void } }> = [];
      for (const step of steps) {
        try {
          const handle = graph.begin(step.waiter, step.targets);
          open.push({ waiter: step.waiter, targets: step.targets, handle });
        } catch (error) {
          expect(error instanceof WaitCycleError || error instanceof WaitCapacityError).toBe(true);
        }
        if (step.release && open.length > 0) open.shift()!.handle.release();
        // Acyclic: a DFS over the open edges never revisits a node on its stack.
        const edges = new Map<string, string[]>();
        for (const wait of open) edges.set(wait.waiter, [...(edges.get(wait.waiter) ?? []), ...wait.targets]);
        const visiting = new Set<string>();
        const done = new Set<string>();
        const dfs = (n: string): void => {
          expect(visiting.has(n)).toBe(false);
          if (done.has(n)) return;
          visiting.add(n);
          for (const next of edges.get(n) ?? []) dfs(next);
          visiting.delete(n);
          done.add(n);
        };
        for (const n of edges.keys()) dfs(n);
      }
    }));
  });
});
