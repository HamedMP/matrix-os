import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RABBIT_RELATIONSHIP_KINDS, wouldCreateCycle, type RabbitGraphRef, type RabbitRelationshipKind } from "../../../packages/contracts/src/rabbits/index.js";

const r = (id: string): RabbitGraphRef => ({ kind: "rabbit", ref: `bot_${id.padEnd(16, "0")}` });
const edge = (from: string, to: string, kind: RabbitRelationshipKind = "hands_off_to") => ({ from: r(from), to: r(to), kind });

describe("relationship cycles (FR-22)", () => {
  it("rejects a hand-off or reports-to edge that closes a loop, and allows the rest", () => {
    const edges = [edge("a", "b"), edge("b", "c")];
    expect(wouldCreateCycle(edges, edge("c", "a"))).toBe(true);
    expect(wouldCreateCycle(edges, edge("a", "c"))).toBe(false);
    expect(wouldCreateCycle(edges, edge("c", "a", "works_with"))).toBe(false);
    expect(wouldCreateCycle([edge("a", "b", "reports_to")], edge("b", "a", "reports_to"))).toBe(true);
    expect(wouldCreateCycle([edge("a", "b", "reviews")], edge("b", "a", "reviews"))).toBe(false);
  });

  it("never lets an acyclic kind reach a cycle by adding only accepted edges", () => {
    const nodes = ["a", "b", "c", "d", "e"];
    fc.assert(fc.property(fc.array(fc.tuple(fc.constantFrom(...nodes), fc.constantFrom(...nodes), fc.constantFrom(...RABBIT_RELATIONSHIP_KINDS)), { maxLength: 30 }), (candidates) => {
      const accepted: ReturnType<typeof edge>[] = [];
      for (const [from, to, kind] of candidates) {
        if (from === to) continue;
        const next = edge(from, to, kind);
        if (!wouldCreateCycle(accepted, next)) accepted.push(next);
      }
      // Topological order exists for each acyclic kind.
      for (const kind of ["hands_off_to", "reports_to"] as const) {
        const graph = accepted.filter((entry) => entry.kind === kind);
        const indegree = new Map(nodes.map((node) => [r(node).ref, 0]));
        for (const entry of graph) indegree.set(entry.to.ref, (indegree.get(entry.to.ref) ?? 0) + 1);
        const queue = [...indegree].filter(([, count]) => count === 0).map(([node]) => node);
        let visited = 0;
        while (queue.length) {
          const node = queue.pop()!;
          visited += 1;
          for (const entry of graph.filter((candidate) => candidate.from.ref === node)) {
            indegree.set(entry.to.ref, indegree.get(entry.to.ref)! - 1);
            if (indegree.get(entry.to.ref) === 0) queue.push(entry.to.ref);
          }
        }
        expect(visited).toBe(nodes.length);
      }
    }));
  });
});
