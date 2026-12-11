import { boundsOf, deserializeScene, type BoxElement, type SceneElement } from "./whiteboard-model";

export interface LegacyEditorElement extends Record<string, unknown> {
  id: string;
  type: string;
}

function baseElement(element: SceneElement) {
  return {
    id: element.id,
    strokeColor: element.stroke,
    backgroundColor: element.fill,
    strokeWidth: element.strokeWidth,
    strokeStyle: "solid",
    fillStyle: "solid",
    angle: 0,
    roughness: 0,
    opacity: 100,
    version: 1,
    versionNonce: 0,
    seed: 1,
    isDeleted: false,
    index: null,
    groupIds: [],
    frameId: null,
    boundElements: null,
    locked: false,
    link: null,
  };
}

function textElement(
  element: BoxElement,
  bounds: { x: number; y: number; width: number; height: number },
  containerId: string | null,
): LegacyEditorElement {
  const fontSize = (containerId ? 16 : 18) + element.strokeWidth * 2;
  return {
    ...baseElement(element),
    ...bounds,
    id: containerId ? `${element.id}-label` : element.id,
    type: "text",
    text: element.text ?? "",
    originalText: element.text ?? "",
    fontSize,
    fontFamily: 2,
    textAlign: "left",
    verticalAlign: "top",
    lineHeight: 1.35,
    containerId,
  };
}

export function legacyElements(raw: unknown): LegacyEditorElement[] {
  return deserializeScene(raw).elements.flatMap((element): LegacyEditorElement[] => {
    const base = baseElement(element);
    const bounds = boundsOf(element);
    if (element.kind === "pen") {
      const origin = element.points[0];
      const points = element.points.map(({ x, y }) => [x - origin.x, y - origin.y]);
      if (points.length === 1) points.push([0.01, 0.01]);
      return [{
        ...base, ...bounds, ...origin, type: "freedraw", points, pressures: [], simulatePressure: true,
      }];
    }
    if (element.kind === "line" || element.kind === "arrow") {
      return [{
        ...base, ...bounds, type: element.kind, x: element.x1, y: element.y1,
        points: [[0, 0], [element.x2 - element.x1, element.y2 - element.y1]],
        startArrowhead: null, endArrowhead: element.kind === "arrow" ? "arrow" : null,
        startBinding: null, endBinding: null,
      }];
    }
    if (element.kind === "text") return [textElement(element, bounds, null)];
    const shape = { ...base, ...bounds, type: element.kind === "ellipse" ? "ellipse" : "rectangle" };
    if (element.kind !== "sticky") return [shape];
    const note = { ...shape, roundness: { type: 3 } };
    if (!("text" in element) || !element.text) return [note];
    const label = textElement(element, bounds, element.id);
    return [{ ...note, boundElements: [{ id: label.id, type: "text" }] }, label];
  });
}
