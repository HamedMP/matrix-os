import { describe, expect, it } from "vitest";
import {
  focusCycle, focusDirection, focusedLeaf, leafRects, leaves, MAX_LEAVES, prune, removeLeaf, resize, singlePane, split,
  swapDirection, toggleZoom, type PaneLayout, type PaneTarget,
} from "./layout";

const t = (tabId: string): PaneTarget => ({ computer: "primary", workspaceId: "w", tabId });
const ids = (layout: PaneLayout) => leaves(layout.root).map((leaf) => leaf.target.tabId);

describe("pane layout", () => {
  it("splits right then down into a nested tree and focuses the new pane", () => {
    let layout = singlePane(t("a"), "A");
    layout = split(layout, "A", "right", t("b"), "B")!;
    layout = split(layout, "B", "down", t("c"), "C")!;
    expect(ids(layout)).toEqual(["a", "b", "c"]);
    expect(layout.focused).toBe("C");
    const rects = leafRects(layout.root);
    expect(rects.get("A")).toEqual({ x: 0, y: 0, w: 0.5, h: 1 });
    expect(rects.get("C")).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
  });

  it("adds a same-axis split beside its sibling instead of nesting", () => {
    let layout = split(singlePane(t("a"), "A"), "A", "right", t("b"), "B")!;
    layout = split(layout, "A", "right", t("c"), "C")!;
    expect(layout.root.kind === "split" && layout.root.children.length).toBe(3);
    expect(ids(layout)).toEqual(["a", "c", "b"]);
    expect(layout.root.kind === "split" && layout.root.sizes).toEqual([0.25, 0.25, 0.5]);
  });

  it("refuses a split past 16 panes", () => {
    let layout = singlePane(t("0"), "L0");
    for (let index = 1; index < MAX_LEAVES; index += 1) layout = split(layout, layout.focused, index % 2 ? "right" : "down", t(String(index)), `L${index}`)!;
    expect(leaves(layout.root)).toHaveLength(MAX_LEAVES);
    expect(split(layout, layout.focused, "right", t("x"))).toBeNull();
  });

  it("moves focus by direction and stops at the edge", () => {
    let layout = split(singlePane(t("a"), "A"), "A", "right", t("b"), "B")!;
    layout = split(layout, "B", "down", t("c"), "C")!;
    expect(focusDirection(layout, "up").focused).toBe("B");
    expect(focusDirection(layout, "left").focused).toBe("A");
    expect(focusDirection(layout, "right").focused).toBe("C");
    expect(focusCycle(layout, 1).focused).toBe("A");
    expect(focusCycle(layout, -1).focused).toBe("B");
  });

  it("closing a pane collapses its split and focuses the neighbour", () => {
    let layout = split(singlePane(t("a"), "A"), "A", "right", t("b"), "B")!;
    layout = removeLeaf(layout, "B")!;
    expect(layout.root).toEqual({ kind: "leaf", id: "A", target: t("a") });
    expect(layout.focused).toBe("A");
    expect(removeLeaf(layout, "A")).toBeNull();
  });

  it("zoom shows the focused pane and focus moves the zoom", () => {
    let layout = split(singlePane(t("a"), "A"), "A", "right", t("b"), "B")!;
    layout = toggleZoom(layout);
    expect(layout.zoomed).toBe("B");
    expect(focusDirection(layout, "left").zoomed).toBe("A");
    expect(toggleZoom(layout).zoomed).toBeNull();
    expect(toggleZoom(singlePane(t("x"))).zoomed).toBeNull();
  });

  it("swaps terminals between neighbours and keeps focus on the moved terminal", () => {
    const layout = split(singlePane(t("a"), "A"), "A", "right", t("b"), "B")!;
    const swapped = swapDirection(layout, "left");
    expect(ids(swapped)).toEqual(["b", "a"]);
    expect(focusedLeaf(swapped).target.tabId).toBe("b");
  });

  it("resizes the nearest divider and never below the minimum", () => {
    let layout = split(singlePane(t("a"), "A"), "A", "right", t("b"), "B")!;
    layout = resize(layout, "left");
    expect(layout.root.kind === "split" && layout.root.sizes[0]).toBeCloseTo(0.45);
    for (let index = 0; index < 30; index += 1) layout = resize(layout, "left");
    expect(layout.root.kind === "split" && layout.root.sizes[0]).toBeGreaterThanOrEqual(0.1);
    expect(resize(layout, "up")).toBe(layout);
  });

  it("prunes leaves whose terminal is gone", () => {
    const layout = split(singlePane(t("a"), "A"), "A", "right", t("b"), "B")!;
    expect(ids(prune(layout, (target) => target.tabId !== "a")!)).toEqual(["b"]);
    expect(prune(layout, () => false)).toBeNull();
  });
});

describe("dividers", () => {
  it("places one divider per split boundary", async () => {
    const { dividers } = await import("./layout");
    let layout = split(singlePane(t("a"), "A"), "A", "right", t("b"), "B")!;
    layout = split(layout, "B", "down", t("c"), "C")!;
    const found = dividers(layout.root);
    expect(found.map((divider) => [divider.axis, divider.at])).toEqual([["row", 0.5], ["column", 0.5]]);
    expect(found[1]!.rect).toEqual({ x: 0.5, y: 0, w: 0.5, h: 1 });
  });
});
