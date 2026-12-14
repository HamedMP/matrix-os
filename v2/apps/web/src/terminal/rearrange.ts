import { layout, leaf, neighbor, panesOf, remove, split, type Direction, type PaneNode } from "./tree";

export type Edge = Direction | "left" | "up";
export type DropZone = Edge | "swap";

const exchange = (node: PaneNode, from: string, to: string): PaneNode => {
  if (node.kind === "pane") return node.paneId === from ? leaf(to) : node.paneId === to ? leaf(from) : node;
  return { ...node, a: exchange(node.a, from, to), b: exchange(node.b, from, to) };
};

export const redock = (tree: PaneNode, from: string, to: string, zone: DropZone): PaneNode => {
  const ids = panesOf(tree);
  if (from === to || !ids.includes(from) || !ids.includes(to)) return tree;
  if (zone === "swap") return exchange(tree, from, to);
  const rest = remove(tree, from);
  if (!rest) return tree;
  const inserted = split(rest, to, from, zone === "left" || zone === "right" ? "right" : "down");
  return zone === "left" || zone === "up" ? exchange(inserted, from, to) : inserted;
};

const spans = (tree: PaneNode, direction: Direction): number => {
  if (tree.kind === "pane") return 1;
  const a = spans(tree.a, direction),
    b = spans(tree.b, direction);
  return tree.direction === direction ? a + b : Math.max(a, b);
};

export const equalize = (tree: PaneNode): PaneNode => {
  if (tree.kind === "pane") return tree;
  const a = spans(tree.a, tree.direction);
  return { ...tree, ratio: a / (a + spans(tree.b, tree.direction)), a: equalize(tree.a), b: equalize(tree.b) };
};

export const adjacent = (tree: PaneNode, from: string, direction: Edge) => {
  const rects = layout(tree);
  const rect = rects.get(from);
  if (!rect) return undefined;
  const across = direction === "left" || direction === "right";
  const origin = across ? "x" : "y",
    size = across ? "width" : "height";
  const cross = across ? "y" : "x",
    span = across ? "height" : "width";
  const forward = direction === "right" || direction === "down";
  let best = 0;
  let target: string | undefined;
  for (const [id, other] of rects) {
    const gap = forward ? other[origin] - rect[origin] - rect[size] : rect[origin] - other[origin] - other[size];
    if (Math.abs(gap) > 1e-8) continue;
    const overlap =
      Math.min(rect[cross] + rect[span], other[cross] + other[span]) - Math.max(rect[cross], other[cross]);
    if (overlap > best) {
      best = overlap;
      target = id;
    }
  }
  return target;
};

export const separate = (tree: PaneNode, focused: string) => {
  const rest = remove(tree, focused);
  if (!rest || rest === tree) return null;
  return { tree: rest, focused: neighbor(tree, focused, -1), zoomed: false };
};
