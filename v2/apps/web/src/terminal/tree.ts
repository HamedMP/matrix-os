import { z } from "zod";

export type Direction = "right" | "down";

export type PaneNode =
  | { readonly kind: "pane"; readonly paneId: string }
  | { readonly kind: "split"; readonly direction: Direction; readonly a: PaneNode; readonly b: PaneNode };

export const PaneNode: z.ZodType<PaneNode> = z.lazy(() =>
  z.union([
    z.strictObject({ kind: z.literal("pane"), paneId: z.string().max(64) }),
    z.strictObject({
      kind: z.literal("split"),
      direction: z.enum(["right", "down"]),
      a: PaneNode,
      b: PaneNode,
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

export const layout = (node: PaneNode, area: Rect = { x: 0, y: 0, width: 1, height: 1 }): Map<string, Rect> => {
  if (node.kind === "pane") return new Map([[node.paneId, area]]);
  const half =
    node.direction === "right"
      ? [
          { ...area, width: area.width / 2 },
          { ...area, x: area.x + area.width / 2, width: area.width / 2 },
        ]
      : [
          { ...area, height: area.height / 2 },
          { ...area, y: area.y + area.height / 2, height: area.height / 2 },
        ];
  const [first, second] = half;
  if (!first || !second) return new Map();
  return new Map([...layout(node.a, first), ...layout(node.b, second)]);
};
