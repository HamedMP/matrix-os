import { describe, expect, it } from "vitest";
import {
  DEFAULT_RABBIT_PLACEMENT, EDGE_MARGIN, RABBIT_SIZE, SNAP_COYOTE, SNAP_ZONE,
  nudgePlacement, parseRabbitPlacement, placeHint, placePeek, releasePlacement, resolveRabbitPoint, snapEdgeAt,
  type RabbitPlacement,
} from "../../../packages/ui/src/matrix-agent/placement";
import { forAll } from "./property";

const VIEW = { width: 1440, height: 900 };

describe("rabbit placement", () => {
  it("starts at the bottom right, above the support launcher and onboarding card, not tucked", () => {
    expect(resolveRabbitPoint(DEFAULT_RABBIT_PLACEMENT, VIEW)).toEqual({ left: 1440 - 48 - 24, top: 900 - 48 - 112, tucked: null });
  });

  it("lights a snap zone within 96 px of the nearest edge", () => {
    expect(snapEdgeAt({ left: 700, top: 400 }, VIEW)).toBeNull();
    expect(snapEdgeAt({ left: VIEW.width - RABBIT_SIZE - SNAP_ZONE, top: 400 }, VIEW)).toBe("right");
    expect(snapEdgeAt({ left: VIEW.width - RABBIT_SIZE - SNAP_ZONE - 1, top: 400 }, VIEW)).toBeNull();
    expect(snapEdgeAt({ left: 30, top: 10 }, VIEW)).toBe("top");
  });

  it("snaps a release inside the zone or within the 24 px coyote margin, tucking half the bubble", () => {
    const inside = releasePlacement({ left: VIEW.width - RABBIT_SIZE - 40, top: 300 }, VIEW);
    expect(inside).toMatchObject({ kind: "tucked", edge: "right" });
    expect(resolveRabbitPoint(inside, VIEW).left).toBe(VIEW.width - RABBIT_SIZE / 2);
    const coyote = releasePlacement({ left: VIEW.width - RABBIT_SIZE - SNAP_ZONE - SNAP_COYOTE, top: 300 }, VIEW);
    expect(coyote.kind).toBe("tucked");
    const outside = releasePlacement({ left: VIEW.width - RABBIT_SIZE - SNAP_ZONE - SNAP_COYOTE - 1, top: 300 }, VIEW);
    expect(outside.kind).toBe("free");
  });

  it("keeps a tucked rabbit on its edge and the free one inside the viewport after a resize", () => {
    const tucked = releasePlacement({ left: 1400, top: 450 }, VIEW);
    const small = { width: 800, height: 500 };
    expect(resolveRabbitPoint(tucked, small).left).toBe(800 - RABBIT_SIZE / 2);
    const free = releasePlacement({ left: 600, top: 400 }, VIEW);
    const point = resolveRabbitPoint(free, { width: 320, height: 240 });
    expect(point.left).toBeGreaterThanOrEqual(EDGE_MARGIN);
    expect(point.left + RABBIT_SIZE).toBeLessThanOrEqual(320 - EDGE_MARGIN);
  });

  it("never leaves the viewport for any placement and any viewport", () => {
    forAll(500, (g) => {
      const viewport = { width: g.int(120, 4000), height: g.int(120, 3000) };
      const placement: RabbitPlacement = g.bool()
        ? { kind: "tucked", edge: g.pick(["left", "right", "top", "bottom"] as const), along: g.int(0, 1000) / 1000 }
        : { kind: "free", x: g.pick(["left", "right"] as const), y: g.pick(["top", "bottom"] as const), dx: g.int(0, 5000), dy: g.int(0, 5000) };
      const point = resolveRabbitPoint(placement, viewport);
      const half = RABBIT_SIZE / 2;
      // At least half the bubble is always on screen.
      expect(point.left).toBeGreaterThanOrEqual(-half);
      expect(point.top).toBeGreaterThanOrEqual(-half);
      expect(point.left + RABBIT_SIZE).toBeLessThanOrEqual(viewport.width + half);
      expect(point.top + RABBIT_SIZE).toBeLessThanOrEqual(viewport.height + half);
      // A drop and a re-resolve is stable (idempotent placement).
      const again = releasePlacement({ left: point.left, top: point.top }, viewport);
      const twice = resolveRabbitPoint(again, viewport);
      expect(resolveRabbitPoint(releasePlacement({ left: twice.left, top: twice.top }, viewport), viewport)).toEqual(twice);
    });
  });

  it("moves with the arrow keys, 32 px with Shift, and frees a tucked rabbit", () => {
    const start: RabbitPlacement = { kind: "free", x: "left", y: "top", dx: 200, dy: 200 };
    expect(resolveRabbitPoint(nudgePlacement(start, "ArrowRight", false, VIEW), VIEW).left).toBe(208);
    expect(resolveRabbitPoint(nudgePlacement(start, "ArrowDown", true, VIEW), VIEW).top).toBe(232);
    const tucked: RabbitPlacement = { kind: "tucked", edge: "right", along: 0.5 };
    expect(nudgePlacement(tucked, "ArrowLeft", false, VIEW).kind).toBe("free");
  });

  it("rejects malformed stored placements", () => {
    expect(parseRabbitPlacement({ kind: "tucked", edge: "middle", along: 0.2 })).toEqual(DEFAULT_RABBIT_PLACEMENT);
    expect(parseRabbitPlacement({ kind: "free", x: "left", y: "top", dx: -5, dy: 1 })).toEqual(DEFAULT_RABBIT_PLACEMENT);
    expect(parseRabbitPlacement("nope")).toEqual(DEFAULT_RABBIT_PLACEMENT);
    expect(parseRabbitPlacement({ kind: "tucked", edge: "left", along: 0.25 })).toEqual({ kind: "tucked", edge: "left", along: 0.25 });
  });
});

describe("placeHint", () => {
  const viewport = { width: 1440, height: 900 };
  const hint = { width: 300, height: 32 };

  it("sits below the bubble when there is room", () => {
    expect(placeHint({ left: 600, top: 300 }, hint, viewport).top).toBe(300 + RABBIT_SIZE + 6);
  });

  it("moves above the bubble at the bottom edge instead of going off-screen", () => {
    const point = { left: 1368, top: 900 - RABBIT_SIZE / 2 };
    const placed = placeHint(point, hint, viewport);
    expect(placed.top + hint.height).toBeLessThanOrEqual(point.top);
    expect(placed.top).toBeGreaterThanOrEqual(8);
  });

  it("always stays inside the viewport", () => {
    forAll(200, (g) => {
      const point = { left: g.int(-30, 1470), top: g.int(-30, 930) };
      const placed = placeHint(point, hint, viewport);
      expect(placed.left).toBeGreaterThanOrEqual(8);
      expect(placed.left + hint.width).toBeLessThanOrEqual(viewport.width - 8);
      expect(placed.top).toBeGreaterThanOrEqual(8);
      expect(placed.top + hint.height).toBeLessThanOrEqual(viewport.height - 8);
    });
  });
});

describe("placePeek", () => {
  const rabbit = { left: 1368, top: 828, width: 48, height: 48 };
  const peek = { width: 300, height: 44 };

  it("opens toward the center, beside the bubble", () => {
    const point = placePeek(rabbit, peek, VIEW, []);
    expect(point).not.toBeNull();
    expect(point!.left + peek.width).toBeLessThanOrEqual(rabbit.left);
  });

  it("never covers the composer", () => {
    forAll(300, (g) => {
      const composer = { left: g.int(0, 1300), top: g.int(0, 860), width: g.int(40, 700), height: g.int(30, 200) };
      const point = placePeek(rabbit, peek, VIEW, [composer]);
      if (!point) return;
      const rect = { ...point, ...peek };
      const overlap = rect.left < composer.left + composer.width && composer.left < rect.left + rect.width
        && rect.top < composer.top + composer.height && composer.top < rect.top + rect.height;
      expect(overlap).toBe(false);
    });
  });
});
