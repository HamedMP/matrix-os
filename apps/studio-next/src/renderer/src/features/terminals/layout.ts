/**
 * The pane tree of one terminal tab (spec 2706 "Panes"): rows and columns of
 * leaves, each leaf one terminal. Pure and serializable, so it is easy to test
 * and to keep in a store. Herdr model: a split starts a new terminal; closing a
 * pane ends its terminal; zoom shows one leaf; focus and swap move by direction.
 */

export type Direction = "left" | "right" | "up" | "down";
export type Axis = "row" | "column";

/** Where a pane's terminal lives: a computer slot and the gateway's terminal ref. */
export interface PaneTarget { computer: string; workspaceId: string; tabId: string }

export interface PaneLeaf { kind: "leaf"; id: string; target: PaneTarget }
export interface PaneSplit { kind: "split"; id: string; axis: Axis; children: PaneNode[]; sizes: number[] }
export type PaneNode = PaneLeaf | PaneSplit;

export interface PaneLayout { root: PaneNode; focused: string; zoomed: string | null }

/** A tab holds at most 16 leaves; split is refused beyond that (spec 2706). */
export const MAX_LEAVES = 16;
const MIN_SIZE = 0.1;
const RESIZE_STEP = 0.05;

let counter = 0;
export const newPaneId = (prefix = "p"): string => `${prefix}${Date.now().toString(36)}${(++counter).toString(36)}`;

export function singlePane(target: PaneTarget, id = newPaneId()): PaneLayout {
  return { root: { kind: "leaf", id, target }, focused: id, zoomed: null };
}

export function leaves(node: PaneNode): PaneLeaf[] {
  return node.kind === "leaf" ? [node] : node.children.flatMap(leaves);
}

export function findLeaf(layout: PaneLayout, id: string): PaneLeaf | undefined {
  return leaves(layout.root).find((leaf) => leaf.id === id);
}

export function focusedLeaf(layout: PaneLayout): PaneLeaf {
  return findLeaf(layout, layout.focused) ?? leaves(layout.root)[0]!;
}

const normalize = (sizes: number[]): number[] => {
  const total = sizes.reduce((sum, size) => sum + size, 0) || 1;
  return sizes.map((size) => size / total);
};

/**
 * Splits `leafId` along `direction` ("right" = side by side, "down" = stacked) with a new
 * leaf for `target`, and focuses it. Returns null when the tab is full or the leaf is gone.
 */
export function split(layout: PaneLayout, leafId: string, direction: "right" | "down", target: PaneTarget, id = newPaneId()): PaneLayout | null {
  if (leaves(layout.root).length >= MAX_LEAVES) return null;
  if (!findLeaf(layout, leafId)) return null;
  const axis: Axis = direction === "right" ? "row" : "column";
  const leaf: PaneLeaf = { kind: "leaf", id, target };
  const visit = (node: PaneNode): PaneNode => {
    if (node.kind === "leaf") {
      if (node.id !== leafId) return node;
      return { kind: "split", id: newPaneId("s"), axis, children: [node, leaf], sizes: [0.5, 0.5] };
    }
    const index = node.children.findIndex((child) => child.kind === "leaf" && child.id === leafId);
    if (index !== -1 && node.axis === axis) {
      // Same axis: the new pane joins this row/column beside its sibling and takes half its share.
      const children = [...node.children];
      children.splice(index + 1, 0, leaf);
      const sizes = [...node.sizes];
      const half = (sizes[index] ?? 0) / 2;
      sizes.splice(index, 1, half, half);
      return { ...node, children, sizes: normalize(sizes) };
    }
    return { ...node, children: node.children.map(visit) };
  };
  return { root: visit(layout.root), focused: id, zoomed: null };
}

/**
 * Removes a leaf. A split left with one child collapses into it. Focus moves to the
 * neighbour that took its place. Returns null when it was the last leaf (the tab closes).
 */
export function removeLeaf(layout: PaneLayout, leafId: string): PaneLayout | null {
  const all = leaves(layout.root);
  if (!all.some((leaf) => leaf.id === leafId)) return layout;
  if (all.length === 1) return null;
  const order = all.map((leaf) => leaf.id);
  const at = order.indexOf(leafId);
  const visit = (node: PaneNode): PaneNode | null => {
    if (node.kind === "leaf") return node.id === leafId ? null : node;
    const kept: PaneNode[] = [];
    const sizes: number[] = [];
    node.children.forEach((child, index) => {
      const next = visit(child);
      if (next) { kept.push(next); sizes.push(node.sizes[index] ?? 0); }
    });
    if (kept.length === 0) return null;
    if (kept.length === 1) return kept[0]!;
    return { ...node, children: kept, sizes: normalize(sizes) };
  };
  const root = visit(layout.root)!;
  const remaining = leaves(root).map((leaf) => leaf.id);
  const focused = layout.focused === leafId ? (order[at - 1] && remaining.includes(order[at - 1]!) ? order[at - 1]! : remaining[0]!) : layout.focused;
  return { root, focused, zoomed: layout.zoomed === leafId ? null : layout.zoomed };
}

/**
 * Drag to rearrange (spec 2706 "Panes"): takes `leafId` out and puts it on the `edge` side of
 * `ontoId`, splitting that pane. The moved leaf keeps its id (its terminal stays attached) and
 * takes focus. Dropping a pane on itself changes nothing.
 */
export function moveLeaf(layout: PaneLayout, leafId: string, ontoId: string, edge: Direction): PaneLayout {
  if (leafId === ontoId) return layout;
  const moving = findLeaf(layout, leafId);
  if (!moving || !findLeaf(layout, ontoId)) return layout;
  const removed = removeLeaf(layout, leafId);
  if (!removed) return layout;
  const axis: Axis = edge === "left" || edge === "right" ? "row" : "column";
  const before = edge === "left" || edge === "up";
  const visit = (node: PaneNode): PaneNode => {
    if (node.kind === "leaf") {
      if (node.id !== ontoId) return node;
      return { kind: "split", id: newPaneId("s"), axis, children: before ? [moving, node] : [node, moving], sizes: [0.5, 0.5] };
    }
    const index = node.children.findIndex((child) => child.kind === "leaf" && child.id === ontoId);
    if (index !== -1 && node.axis === axis) {
      const children = [...node.children];
      children.splice(before ? index : index + 1, 0, moving);
      const sizes = [...node.sizes];
      const half = (sizes[index] ?? 0) / 2;
      sizes.splice(index, 1, half, half);
      return { ...node, children, sizes: normalize(sizes) };
    }
    return { ...node, children: node.children.map(visit) };
  };
  return { root: visit(removed.root), focused: leafId, zoomed: null };
}

/** The edge of a pane nearest a point (fractions 0..1 across it), for the drop zone. */
export function nearestEdge(x: number, y: number): Direction {
  const distances: Array<[Direction, number]> = [["left", x], ["right", 1 - x], ["up", y], ["down", 1 - y]];
  return distances.reduce((best, next) => (next[1] < best[1] ? next : best))[0];
}

export interface Rect { x: number; y: number; w: number; h: number }

/** Each leaf's rectangle in a unit square, for directional focus and swap. */
export function leafRects(node: PaneNode, rect: Rect = { x: 0, y: 0, w: 1, h: 1 }, into = new Map<string, Rect>()): Map<string, Rect> {
  if (node.kind === "leaf") { into.set(node.id, rect); return into; }
  let offset = 0;
  node.children.forEach((child, index) => {
    const share = node.sizes[index] ?? 1 / node.children.length;
    const childRect = node.axis === "row"
      ? { x: rect.x + rect.w * offset, y: rect.y, w: rect.w * share, h: rect.h }
      : { x: rect.x, y: rect.y + rect.h * offset, w: rect.w, h: rect.h * share };
    leafRects(child, childRect, into);
    offset += share;
  });
  return into;
}

/** The nearest leaf from `fromId` in a direction, or null at the edge. */
export function neighbour(layout: PaneLayout, fromId: string, direction: Direction): string | null {
  const rects = leafRects(layout.root);
  const from = rects.get(fromId);
  if (!from) return null;
  const cx = from.x + from.w / 2;
  const cy = from.y + from.h / 2;
  const eps = 1e-6;
  let best: { id: string; score: number } | null = null;
  for (const [id, rect] of rects) {
    if (id === fromId) continue;
    let gap: number;
    let overlap: number;
    if (direction === "left") { gap = from.x - (rect.x + rect.w); overlap = Math.min(from.y + from.h, rect.y + rect.h) - Math.max(from.y, rect.y); }
    else if (direction === "right") { gap = rect.x - (from.x + from.w); overlap = Math.min(from.y + from.h, rect.y + rect.h) - Math.max(from.y, rect.y); }
    else if (direction === "up") { gap = from.y - (rect.y + rect.h); overlap = Math.min(from.x + from.w, rect.x + rect.w) - Math.max(from.x, rect.x); }
    else { gap = rect.y - (from.y + from.h); overlap = Math.min(from.x + from.w, rect.x + rect.w) - Math.max(from.x, rect.x); }
    if (gap < -eps || overlap <= eps) continue;
    const distance = Math.hypot(rect.x + rect.w / 2 - cx, rect.y + rect.h / 2 - cy);
    const score = gap * 10 + distance;
    if (!best || score < best.score) best = { id, score };
  }
  return best?.id ?? null;
}

export function focus(layout: PaneLayout, leafId: string): PaneLayout {
  if (!findLeaf(layout, leafId) || layout.focused === leafId) return layout;
  return { ...layout, focused: leafId, zoomed: layout.zoomed ? leafId : null };
}

export function focusDirection(layout: PaneLayout, direction: Direction): PaneLayout {
  const target = neighbour(layout, layout.focused, direction);
  return target ? focus(layout, target) : layout;
}

/** ⌘] / ⌘[: the next or previous pane in reading order, wrapping. */
export function focusCycle(layout: PaneLayout, delta: 1 | -1): PaneLayout {
  const order = leaves(layout.root).map((leaf) => leaf.id);
  if (order.length < 2) return layout;
  const at = Math.max(0, order.indexOf(layout.focused));
  return focus(layout, order[(at + delta + order.length) % order.length]!);
}

/** Swaps the focused leaf's terminal with its neighbour's; focus follows the terminal. */
export function swapDirection(layout: PaneLayout, direction: Direction): PaneLayout {
  const otherId = neighbour(layout, layout.focused, direction);
  if (!otherId) return layout;
  const a = findLeaf(layout, layout.focused)!;
  const b = findLeaf(layout, otherId)!;
  const visit = (node: PaneNode): PaneNode => {
    if (node.kind === "leaf") {
      if (node.id === a.id) return { ...b };
      if (node.id === b.id) return { ...a };
      return node;
    }
    return { ...node, children: node.children.map(visit) };
  };
  return { ...layout, root: visit(layout.root) };
}

export function toggleZoom(layout: PaneLayout): PaneLayout {
  if (leaves(layout.root).length < 2) return { ...layout, zoomed: null };
  return { ...layout, zoomed: layout.zoomed ? null : layout.focused };
}

/**
 * Moves the focused pane's divider toward `direction` (Herdr resize): its trailing divider
 * when it has one, else its leading one, in the nearest split on that axis.
 */
export function resize(layout: PaneLayout, direction: Direction): PaneLayout {
  const axis: Axis = direction === "left" || direction === "right" ? "row" : "column";
  const delta = direction === "right" || direction === "down" ? RESIZE_STEP : -RESIZE_STEP;
  const contains = (node: PaneNode, id: string): boolean => node.kind === "leaf" ? node.id === id : node.children.some((child) => contains(child, id));
  let done = false;
  const visit = (node: PaneNode): PaneNode => {
    if (node.kind === "leaf") return node;
    // Deepest split first: the divider closest to the pane moves.
    const children = node.children.map(visit);
    if (done) return { ...node, children };
    const index = children.findIndex((child) => contains(child, layout.focused));
    if (node.axis !== axis || index === -1 || children.length < 2) return { ...node, children };
    const before = index + 1 < children.length ? index : index - 1;
    const after = before + 1;
    const sizes = [...node.sizes];
    const next = [sizes[before]! + delta, sizes[after]! - delta];
    if (next[0]! < MIN_SIZE || next[1]! < MIN_SIZE) return { ...node, children };
    sizes[before] = next[0]!;
    sizes[after] = next[1]!;
    done = true;
    return { ...node, children, sizes };
  };
  const root = visit(layout.root);
  return done ? { ...layout, root } : layout;
}

/** Sets one split's sizes (divider drag). Sizes are clamped and normalized. */
export function setSizes(layout: PaneLayout, splitId: string, sizes: number[]): PaneLayout {
  const visit = (node: PaneNode): PaneNode => {
    if (node.kind === "leaf") return node;
    if (node.id === splitId && sizes.length === node.children.length) {
      return { ...node, sizes: normalize(sizes.map((size) => Math.max(MIN_SIZE, size))) };
    }
    return { ...node, children: node.children.map(visit) };
  };
  return { ...layout, root: visit(layout.root) };
}

/** Drops leaves whose terminal is gone (on restore). Null when nothing is left. */
export function prune(layout: PaneLayout, alive: (target: PaneTarget) => boolean): PaneLayout | null {
  let current: PaneLayout | null = layout;
  for (const leaf of leaves(layout.root)) {
    if (!current) break;
    if (!alive(leaf.target)) current = removeLeaf(current, leaf.id);
  }
  return current;
}

/** Points a leaf at another terminal (open a terminal into the focused pane). */
export function retarget(layout: PaneLayout, leafId: string, target: PaneTarget): PaneLayout {
  const visit = (node: PaneNode): PaneNode => node.kind === "leaf"
    ? (node.id === leafId ? { ...node, target } : node)
    : { ...node, children: node.children.map(visit) };
  return { ...layout, root: visit(layout.root) };
}

export const sameTarget = (a: PaneTarget, b: PaneTarget): boolean =>
  a.computer === b.computer && a.workspaceId === b.workspaceId && a.tabId === b.tabId;

/** A divider between two children of a split, in unit coordinates (for drag handles). */
export interface DividerSpec { splitId: string; index: number; axis: Axis; at: number; rect: Rect; sizes: number[] }

export function dividers(node: PaneNode, rect: Rect = { x: 0, y: 0, w: 1, h: 1 }, into: DividerSpec[] = []): DividerSpec[] {
  if (node.kind === "leaf") return into;
  let offset = 0;
  node.children.forEach((child, index) => {
    const share = node.sizes[index] ?? 1 / node.children.length;
    const childRect = node.axis === "row"
      ? { x: rect.x + rect.w * offset, y: rect.y, w: rect.w * share, h: rect.h }
      : { x: rect.x, y: rect.y + rect.h * offset, w: rect.w, h: rect.h * share };
    if (index > 0) into.push({ splitId: node.id, index, axis: node.axis, at: node.axis === "row" ? childRect.x : childRect.y, rect, sizes: node.sizes });
    dividers(child, childRect, into);
    offset += share;
  });
  return into;
}
