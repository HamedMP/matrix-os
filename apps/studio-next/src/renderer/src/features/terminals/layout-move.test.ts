import { describe, expect, it } from "vitest";
import { leafRects, leaves, moveLeaf, nearestEdge, singlePane, split, type PaneLayout, type PaneTarget } from "./layout";

const t = (tabId: string): PaneTarget => ({ computer: "primary", workspaceId: "w", tabId });
const ids = (layout: PaneLayout) => leaves(layout.root).map((leaf) => leaf.id);

// Dragging a pane header onto another pane puts it on that pane's nearest edge (spec 2706 "Panes").
describe("drag a pane to rearrange", () => {
  const three = () => split(split(singlePane(t("a"), "A"), "A", "right", t("b"), "B")!, "B", "right", t("c"), "C")!;

  it("puts the pane on the left of the target and keeps its id and focus", () => {
    const moved = moveLeaf(three(), "C", "A", "left");
    expect(ids(moved)).toEqual(["C", "A", "B"]);
    expect(moved.focused).toBe("C");
  });

  it("stacks the pane under the target when dropped on its bottom edge", () => {
    const moved = moveLeaf(three(), "A", "C", "down");
    expect(ids(moved)).toEqual(["B", "C", "A"]);
    const rects = leafRects(moved.root);
    expect(rects.get("A")?.y).toBe(0.5);
    expect(rects.get("A")?.x).toBe(rects.get("C")?.x);
  });

  it("changes nothing when dropped on itself", () => {
    const layout = three();
    expect(moveLeaf(layout, "B", "B", "up")).toBe(layout);
  });

  it("picks the nearest edge of the pane under the pointer", () => {
    expect(nearestEdge(0.1, 0.5)).toBe("left");
    expect(nearestEdge(0.95, 0.4)).toBe("right");
    expect(nearestEdge(0.5, 0.05)).toBe("up");
    expect(nearestEdge(0.4, 0.9)).toBe("down");
  });
});
