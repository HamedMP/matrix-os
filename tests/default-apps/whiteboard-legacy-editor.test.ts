import { describe, expect, it } from "vitest";
import { legacyElements } from "../../home/apps/whiteboard/src/legacy-elements";

const style = { stroke: "#121212", fill: "transparent", strokeWidth: 2 };

describe("Whiteboard legacy board restore", () => {
  it("retains order, signed arrow coordinates, a one-point pen mark, and editable note content", () => {
    const elements = legacyElements({ version: 1, elements: [
      { ...style, id: "rect", kind: "rect", x: 30, y: 30, width: -10, height: 30 },
      { ...style, id: "arrow", kind: "arrow", x1: 90, y1: 40, x2: 20, y2: 10 },
      { ...style, id: "dot", kind: "pen", points: [{ x: 25, y: 45 }] },
      { ...style, id: "note", kind: "sticky", fill: "#ffe9a8", x: 5, y: 7, width: 90, height: 55, text: "Review\nthis" },
    ] });
    expect(elements.map((element) => element.id)).toEqual(["rect", "arrow", "dot", "note", "note-label"]);
    expect(elements[0]).toMatchObject({ type: "rectangle", x: 20, width: 10 });
    expect(elements[1]).toMatchObject({ type: "arrow", x: 90, y: 40, points: [[0, 0], [-70, -30]], endArrowhead: "arrow" });
    expect(elements[2]).toMatchObject({ type: "freedraw", x: 25, y: 45, points: [[0, 0], [0.01, 0.01]] });
    expect(elements[3]).toMatchObject({ backgroundColor: "#ffe9a8", boundElements: [{ id: "note-label", type: "text" }] });
    expect(elements[4]).toMatchObject({ type: "text", text: "Review\nthis", containerId: "note" });
  });
});
