import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, type SimulationNodeDatum } from "d3-force";

export interface LayoutInput {
  ids: readonly string[];
  /** Index pairs into `ids`. */
  edges: ReadonlyArray<readonly [number, number]>;
  /** Pinned position for the focus node, if any (index into ids). */
  focusIndex?: number | null;
}

export interface LayoutFrame {
  /** x0, y0, x1, y1, … in layout units around (0, 0). */
  positions: Float32Array;
  done: boolean;
  tick: number;
}

export const LAYOUT_TICKS = 300;
/** Upper bound of ticks per slice. */
export const LAYOUT_SLICE_TICKS = 10;
/** Each slice stops ticking once it has used this much time, so the inline fallback never blocks input. */
export const LAYOUT_SLICE_BUDGET_MS = 12;

interface Node extends SimulationNodeDatum { index: number }

/** Deterministic start positions on a sunflower spiral, so the same graph settles the same way. */
function seed(count: number): Node[] {
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: count }, (_, index) => {
    const radius = 12 * Math.sqrt(index + 0.5);
    return { index, x: radius * Math.cos(index * golden), y: radius * Math.sin(index * golden) };
  });
}

/**
 * Runs the force layout in slices, yielding a frame after each. The caller decides where it runs
 * (a worker in the app, inline in tests) and stops pulling frames to cancel.
 */
export function* layoutFrames(input: LayoutInput, ticks = LAYOUT_TICKS): Generator<LayoutFrame> {
  const nodes = seed(input.ids.length);
  if (input.focusIndex != null && nodes[input.focusIndex]) {
    const focus = nodes[input.focusIndex]!;
    focus.fx = 0;
    focus.fy = 0;
  }
  const links = input.edges.map(([source, target]) => ({ source, target }));
  const simulation = forceSimulation<Node>(nodes)
    .force("charge", forceManyBody<Node>().strength(-140).theta(0.9).distanceMax(600))
    .force("link", forceLink<Node, { source: number; target: number }>(links).distance(100).strength(0.4))
    .force("collide", forceCollide<Node>(8))
    .force("center", forceCenter(0, 0))
    .stop();
  const positions = new Float32Array(nodes.length * 2);
  const copy = () => {
    for (const node of nodes) {
      positions[node.index * 2] = node.x ?? 0;
      positions[node.index * 2 + 1] = node.y ?? 0;
    }
  };
  let tick = 0;
  while (tick < ticks) {
    const started = performance.now();
    let step = 0;
    do {
      simulation.tick(1);
      step++;
    } while (step < LAYOUT_SLICE_TICKS && tick + step < ticks && performance.now() - started < LAYOUT_SLICE_BUDGET_MS);
    tick += step;
    copy();
    const done = tick >= ticks || simulation.alpha() < simulation.alphaMin();
    yield { positions: positions.slice(), done, tick };
    if (done) return;
  }
}
