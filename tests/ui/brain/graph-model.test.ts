import { describe, expect, it } from "vitest";
import { layoutFrames } from "../../../packages/ui/src/brain/graph/layout.js";
import { hitTest, layoutInputFor, nodeRadius, relativeTime } from "../../../packages/ui/src/brain/graph/graph-model.js";

const node = (id: string, linkCount = 0) => ({ id, path: `${id}.md`, title: id, type: "note" as const, linkCount, updatedAt: "2026-12-07T10:00:00.000Z" });

describe("graph model", () => {
  it("maps edges to index pairs, drops dangling ones, and pins the focus", () => {
    const input = layoutInputFor({ nodes: [node("a"), node("b")], edges: [{ source: "a", target: "b" }, { source: "a", target: "zz" }], hiddenCount: 0, typeCounts: {}, focus: "b.md" });
    expect(input.edges).toEqual([[0, 1]]);
    expect(input.focusIndex).toBe(1);
  });

  it("hit-tests in world coordinates with tolerance", () => {
    const positions = new Float32Array([0, 0, 100, 0]);
    const nodes = [node("a"), node("b", 9)];
    expect(hitTest(nodes, positions, { x: 50, y: 50, scale: 1 }, 50, 50)).toBe(0);
    expect(hitTest(nodes, positions, { x: 50, y: 50, scale: 1 }, 150 + nodeRadius(nodes[1]!) + 2, 50)).toBe(1);
    expect(hitTest(nodes, positions, { x: 50, y: 50, scale: 1 }, 100, 100)).toBe(-1);
  });

  it("gives connected note labels room around a pinned focus", () => {
    const ids = Array.from({ length: 13 }, (_, index) => String(index));
    const edges = ids.slice(1).map((_, index) => [0, index + 1] as const);
    const frames = [...layoutFrames({ ids, edges, focusIndex: 0 })];
    const positions = frames.at(-1)!.positions;
    const distances = edges.map(([, index]) => Math.hypot(positions[index * 2]!, positions[index * 2 + 1]!));
    distances.sort((a, b) => a - b);
    expect(positions.slice(0, 2)).toEqual(new Float32Array([0, 0]));
    expect(distances[6]).toBeGreaterThan(85);
  });

  it("lays out 2,000 nodes in bounded slices that each stay short", () => {
    const count = 2_000;
    const ids = Array.from({ length: count }, (_, i) => String(i));
    const edges = Array.from({ length: 4_000 }, (_, i) => [i % count, (i * 7 + 13) % count] as const);
    let frames = 0;
    let slowest = 0;
    let ticks = 0;
    let last: Float32Array | null = null;
    const iterator = layoutFrames({ ids, edges }, 60);
    for (;;) {
      const started = performance.now();
      const next = iterator.next();
      // Frame 1 includes building the simulation, which happens once and in the worker.
      if (frames > 0) slowest = Math.max(slowest, performance.now() - started);
      if (next.done) break;
      frames++;
      ticks = next.value.tick;
      last = next.value.positions;
    }
    expect(frames).toBeGreaterThan(1);
    expect(ticks).toBe(60);
    expect(last).toHaveLength(count * 2);
    expect([...last!].every(Number.isFinite)).toBe(true);
    // A slice stops after its 12 ms budget plus one tick. This lane only catches a lost time budget
    // (an unbounded slice takes seconds); the 50 ms long-task budget is measured in the perf lane.
    expect(slowest).toBeLessThan(400);
  });

  it("formats relative edit times", () => {
    const now = Date.parse("2026-12-08T10:00:00.000Z");
    expect(relativeTime("2026-12-08T09:30:00.000Z", now)).toBe("30 min ago");
    expect(relativeTime("2026-12-07T08:00:00.000Z", now)).toBe("yesterday");
  });
});
