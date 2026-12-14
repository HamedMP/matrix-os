import { expect, it } from "vite-plus/test";
import { adjacent, redock, equalize, separate } from "./rearrange";

import { layout, leaf, neighbor, panesOf, remove, split, type Direction, type PaneNode } from "./tree";

const area = (rects: Map<string, { width: number; height: number }>) =>
  [...rects.values()].reduce((sum, rect) => sum + rect.width * rect.height, 0);

it("splits, removes and keeps every pane tiling the whole workspace", () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  for (let round = 0; round < 200; round++) {
    let tree: PaneNode | null = leaf("p0");
    const alive = ["p0"];
    for (let step = 1; step < 12; step++) {
      if (!tree) break;
      if (random() < 0.65 || alive.length === 1) {
        const target = alive[Math.floor(random() * alive.length)] ?? "p0";
        const direction: Direction = random() < 0.5 ? "right" : "down";
        tree = split(tree, target, `p${step}`, direction);
        alive.push(`p${step}`);
      } else {
        const [gone] = alive.splice(Math.floor(random() * alive.length), 1);
        tree = remove(tree, gone ?? "");
      }
      if (!tree) break;
      expect(new Set(panesOf(tree))).toEqual(new Set(alive));
      expect(area(layout(tree))).toBeCloseTo(1, 9);
    }
  }
});

it("removing the last pane empties the tab and focus wraps around", () => {
  const tree = split(split(leaf("a"), "a", "b", "right"), "b", "c", "down");
  expect(panesOf(tree)).toEqual(["a", "b", "c"]);
  expect(neighbor(tree, "c", 1)).toBe("a");
  expect(neighbor(tree, "a", -1)).toBe("c");
  expect(remove(leaf("a"), "a")).toBeNull();
  expect(layout(tree).get("c")).toEqual({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 });
});

it("redocks without duplicating sessions and balances three adjacent columns", () => {
  const tree = split(split(leaf("a"), "a", "b", "right"), "b", "c", "down");
  expect(adjacent(tree, "c", "left")).toBe("a");
  expect(adjacent(tree, "b", "down")).toBe("c");
  expect(panesOf(redock(tree, "a", "c", "swap"))).toEqual(["c", "b", "a"]);
  expect(redock(tree, "a", "gone", "right")).toBe(tree);
  const next = equalize(redock(tree, "c", "b", "left"));
  expect(panesOf(next)).toEqual(["a", "c", "b"]);
  for (const rect of layout(next).values()) expect(rect.width).toBeCloseTo(1 / 3);
  const rest = separate(next, "c");
  expect(rest && panesOf(rest.tree)).toEqual(["a", "b"]);
  expect(rest?.focused).toBe("a");
  expect(separate(leaf("only"), "only")).toBeNull();
});
