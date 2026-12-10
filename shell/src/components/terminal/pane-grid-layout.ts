import type { PaneNode } from "@/stores/terminal-store";

export type PaneLeaf = Extract<PaneNode, { type: "pane" }>;
type PaneSplit = Extract<PaneNode, { type: "split" }>;
/** A box in fractions of the grid (0..1). */
export type PaneRect = { x: number; y: number; w: number; h: number };
export interface PaneDivider { key: string; direction: PaneSplit["direction"]; rect: PaneRect; ratio: number }

const FULL: PaneRect = { x: 0, y: 0, w: 1, h: 1 };
const EPS = 1e-6;
/** Half the 4 px gutter between neighbouring panes. */
const HALF_GUTTER = 2;

function firstLeafId(node: PaneNode): string {
  return node.type === "pane" ? node.id : firstLeafId(node.children[0]);
}

/** Split nodes carry no id; the first panes of its two sides name a split uniquely within one tree. */
export function splitKey(node: PaneSplit): string {
  return `${firstLeafId(node.children[0])}|${firstLeafId(node.children[1])}`;
}

/**
 * Where every pane and divider of a tree sits, in reading order. The grid renders panes flat from this, so
 * splitting, closing or zooming a pane never re-parents (and so never remounts) the others (Herdr parity).
 */
export function layoutPaneTree(tree: PaneNode, ratioOf: (split: PaneSplit) => number = (split) => split.ratio) {
  const slots: Array<{ leaf: PaneLeaf; rect: PaneRect }> = [];
  const dividers: PaneDivider[] = [];
  const walk = (node: PaneNode, rect: PaneRect) => {
    if (node.type === "pane") { slots.push({ leaf: node, rect }); return; }
    const ratio = ratioOf(node);
    const row = node.direction === "horizontal";
    const first = row ? { ...rect, w: rect.w * ratio } : { ...rect, h: rect.h * ratio };
    const second = row ? { ...rect, x: rect.x + first.w, w: rect.w - first.w } : { ...rect, y: rect.y + first.h, h: rect.h - first.h };
    walk(node.children[0], first);
    dividers.push({ key: splitKey(node), direction: node.direction, rect, ratio });
    walk(node.children[1], second);
  };
  walk(tree, FULL);
  return { slots, dividers };
}

/** Each pane's box, keyed by pane id. */
export function paneRects(tree: PaneNode): Map<string, PaneRect> {
  return new Map(layoutPaneTree(tree).slots.map(({ leaf, rect }) => [leaf.id, rect]));
}

const pct = (fraction: number) => `${Math.round(fraction * 1e6) / 1e4}%`;
const offset = (fraction: number, px: number) => (px === 0 ? pct(fraction) : `calc(${pct(fraction)} ${px > 0 ? "+" : "-"} ${Math.abs(px)}px)`);

/** Absolute position for a box: edges inside the grid give up half the gutter, edges on the grid's border none. */
export function slotStyle(rect: PaneRect): { left: string; top: string; width: string; height: string } {
  const left = rect.x > EPS ? HALF_GUTTER : 0;
  const top = rect.y > EPS ? HALF_GUTTER : 0;
  const right = rect.x + rect.w < 1 - EPS ? HALF_GUTTER : 0;
  const bottom = rect.y + rect.h < 1 - EPS ? HALF_GUTTER : 0;
  return { left: offset(rect.x, left), top: offset(rect.y, top), width: offset(rect.w, -(left + right)), height: offset(rect.h, -(top + bottom)) };
}

/** The 4 px gutter of a split, centred on the boundary between its two sides. */
export function dividerStyle(divider: PaneDivider): { left: string; top: string; width: string; height: string } {
  const span = slotStyle(divider.rect);
  const { rect, ratio } = divider;
  return divider.direction === "horizontal"
    ? { ...span, left: offset(rect.x + rect.w * ratio, -HALF_GUTTER), width: `${HALF_GUTTER * 2}px` }
    : { ...span, top: offset(rect.y + rect.h * ratio, -HALF_GUTTER), height: `${HALF_GUTTER * 2}px` };
}
