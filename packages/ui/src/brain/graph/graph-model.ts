import type { BrainGraph, BrainGraphNode, BrainGraphNodeType } from "@matrix-os/contracts/brain";
import type { LayoutInput } from "./layout.js";

export const GRAPH_TYPE_LABELS: Readonly<Record<BrainGraphNodeType, string>> = {
  note: "Notes", person: "People", project: "Projects", daily: "Daily notes",
};
export const GRAPH_TYPES: readonly BrainGraphNodeType[] = ["note", "person", "project", "daily"];

/** CSS custom properties per node type; values come from Studio tokens in graph.css (light and dark). */
export const GRAPH_TYPE_VARS: Readonly<Record<BrainGraphNodeType, string>> = {
  note: "--mxb-graph-note", person: "--mxb-graph-person", project: "--mxb-graph-project", daily: "--mxb-graph-daily",
};

export function layoutInputFor(graph: BrainGraph): LayoutInput {
  const index = new Map(graph.nodes.map((node, i) => [node.id, i]));
  const edges: Array<[number, number]> = [];
  for (const edge of graph.edges) {
    const a = index.get(edge.source);
    const b = index.get(edge.target);
    if (a !== undefined && b !== undefined) edges.push([a, b]);
  }
  const focusIndex = graph.focus ? graph.nodes.findIndex((node) => node.path === graph.focus) : -1;
  return { ids: graph.nodes.map((node) => node.id), edges, focusIndex: focusIndex >= 0 ? focusIndex : null };
}

/** Node radius grows with links, capped so hubs never swallow neighbours. */
export function nodeRadius(node: Pick<BrainGraphNode, "linkCount">): number {
  return Math.min(14, 4 + Math.sqrt(node.linkCount) * 1.6);
}

export interface Viewport { x: number; y: number; scale: number }

/** The node under a screen point, within its radius plus a small tolerance (hover intent). */
export function hitTest(
  nodes: readonly BrainGraphNode[], positions: Float32Array, viewport: Viewport, sx: number, sy: number, tolerance = 4,
): number {
  const wx = (sx - viewport.x) / viewport.scale;
  const wy = (sy - viewport.y) / viewport.scale;
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const dx = positions[i * 2]! - wx;
    const dy = positions[i * 2 + 1]! - wy;
    const distance = Math.hypot(dx, dy);
    const limit = nodeRadius(nodes[i]!) + tolerance / viewport.scale;
    if (distance <= limit && distance < bestDistance) { best = i; bestDistance = distance; }
  }
  return best;
}

export function relativeTime(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString();
}
