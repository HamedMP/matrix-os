import { describe, expect, it } from "vitest";
import { ASK_CARD_HEIGHT, ASK_CARD_MARGIN, placeAskCard } from "../../../home/apps/_shared/office-ui/ask/ask-context";

const viewport = { width: 1000, height: 800 };

describe("placeAskCard", () => {
  // Fault: the card opens below the window or past its right edge.
  it("goes below with room, above near the bottom, and stays inside the window", () => {
    expect(placeAskCard({ top: 100, bottom: 120, left: 200 }, viewport, 6)).toEqual({ top: 126, left: 200, maxHeight: 800 - ASK_CARD_MARGIN - 126 });
    expect(placeAskCard({ top: 700, bottom: 720, left: 200 }, viewport, 6)).toEqual({ top: 700 - 6 - ASK_CARD_HEIGHT, left: 200, maxHeight: ASK_CARD_HEIGHT });
    expect(placeAskCard({ top: 100, bottom: 120, left: 950 }, viewport, 6).left).toBe(1000 - ASK_CARD_MARGIN - 420);
    const tiny = placeAskCard({ top: 150, bottom: 170, left: 10 }, { width: 300, height: 320 }, 6);
    expect(tiny.top).toBeGreaterThanOrEqual(ASK_CARD_MARGIN);
    // Fault: a growing answer pushes the card's actions past the window's bottom edge.
    expect(tiny.top + tiny.maxHeight).toBeLessThanOrEqual(320 - ASK_CARD_MARGIN);
  });
});
