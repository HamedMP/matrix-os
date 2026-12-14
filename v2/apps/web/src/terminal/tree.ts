import { z } from "zod";

export type Direction = "right" | "down";

export type PaneNode =
  | { readonly kind: "pane"; readonly paneId: string }
  | {
      readonly kind: "split";
      readonly direction: Direction;
      readonly a: PaneNode;
      readonly b: PaneNode;
      readonly ratio?: number | undefined;
    };

export const PaneNode: z.ZodType<PaneNode> = z.lazy(() =>
  z.union([
    z.strictObject({ kind: z.literal("pane"), paneId: z.string().max(64) }),
    z.strictObject({
      kind: z.literal("split"),
      direction: z.enum(["right", "down"]),
      a: PaneNode,
      b: PaneNode,
      ratio: z.number().min(0.1).max(0.9).optional(),
    }),
  ]),
);

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export const leaf = (paneId: string): PaneNode => ({ kind: "pane", paneId });

export const panesOf = (node: PaneNode): string[] =>
  node.kind === "pane" ? [node.paneId] : [...panesOf(node.a), ...panesOf(node.b)];

export const split = (node: PaneNode, target: string, paneId: string, direction: Direction): PaneNode => {
  if (node.kind === "pane")
    return node.paneId === target ? { kind: "split", direction, a: node, b: leaf(paneId) } : node;
  return { ...node, a: split(node.a, target, paneId, direction), b: split(node.b, target, paneId, direction) };
};

export const remove = (node: PaneNode, target: string): PaneNode | null => {
  if (node.kind === "pane") return node.paneId === target ? null : node;
  const a = remove(node.a, target);
  const b = remove(node.b, target);
  if (!a) return b;
  if (!b) return a;
  return a === node.a && b === node.b ? node : { ...node, a, b };
};

export const neighbor = (node: PaneNode, from: string, step: 1 | -1): string => {
  const order = panesOf(node);
  const at = order.indexOf(from);
  if (at === -1) return order[0] ?? from;
  return order[(at + step + order.length) % order.length] ?? from;
};

export const ratioLimits = { min: 0.1, max: 0.9 } as const;

const clampRatio = (ratio: number) => Math.min(ratioLimits.max, Math.max(ratioLimits.min, ratio));

export const resize = (node: PaneNode, path: string, ratio: number): PaneNode => {
  if (node.kind === "pane") return node;
  if (path === "") return { ...node, ratio: clampRatio(ratio) };
  const [side, rest] = [path.slice(0, 1), path.slice(1)];
  return side === "a" ? { ...node, a: resize(node.a, rest, ratio) } : { ...node, b: resize(node.b, rest, ratio) };
};

export type Divider = {
  readonly path: string;
  readonly direction: Direction;
  readonly ratio: number;
  readonly area: Rect;
};

export const dividers = (node: PaneNode, area: Rect = { x: 0, y: 0, width: 1, height: 1 }, path = ""): Divider[] => {
  if (node.kind === "pane") return [];
  const [first, second] = halves(node, area);
  return [
    { path, direction: node.direction, ratio: node.ratio ?? 0.5, area },
    ...dividers(node.a, first, `${path}a`),
    ...dividers(node.b, second, `${path}b`),
  ];
};

const halves = (node: Extract<PaneNode, { kind: "split" }>, area: Rect): readonly [Rect, Rect] => {
  const ratio = node.ratio ?? 0.5;
  if (node.direction === "right") {
    const width = area.width * ratio;
    return [
      { ...area, width },
      { ...area, x: area.x + width, width: area.width - width },
    ];
  }
  const height = area.height * ratio;
  return [
    { ...area, height },
    { ...area, y: area.y + height, height: area.height - height },
  ];
};

export const layout = (node: PaneNode, area: Rect = { x: 0, y: 0, width: 1, height: 1 }): Map<string, Rect> => {
  if (node.kind === "pane") return new Map([[node.paneId, area]]);
  const [first, second] = halves(node, area);
  return new Map([...layout(node.a, first), ...layout(node.b, second)]);
};

export const splitAround = (node: PaneNode, paneId: string, direction: Direction, path = ""): Divider | null => {
  if (node.kind === "pane") return null;
  const side = panesOf(node.a).includes(paneId) ? "a" : panesOf(node.b).includes(paneId) ? "b" : null;
  if (side === null) return null;
  const deeper = splitAround(side === "a" ? node.a : node.b, paneId, direction, `${path}${side}`);
  if (deeper) return deeper;
  return node.direction === direction
    ? { path, direction, ratio: node.ratio ?? 0.5, area: { x: 0, y: 0, width: 1, height: 1 } }
    : null;
};
