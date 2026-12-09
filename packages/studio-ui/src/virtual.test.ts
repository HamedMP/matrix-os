import { describe, expect, it } from "vitest";
import { rowOffsets, visibleRange } from "./lib/virtual";

describe("virtual list windowing", () => {
  it("renders only the rows in view plus overscan for 156 terminals", () => {
    const offsets = rowOffsets(156, 28);
    const range = visibleRange(offsets, 0, 560, 4);
    expect(range).toEqual({ start: 0, end: 25, padTop: 0, padBottom: (156 - 25) * 28, total: 156 * 28 });
    const scrolled = visibleRange(offsets, 28 * 100, 560, 4);
    expect(scrolled.start).toBe(96);
    expect(scrolled.end).toBe(125);
    expect(scrolled.padTop + (scrolled.end - scrolled.start) * 28 + scrolled.padBottom).toBe(156 * 28);
  });

  it("handles mixed header and row heights", () => {
    const heights = (index: number) => (index % 5 === 0 ? 24 : 28);
    const offsets = rowOffsets(50, heights);
    expect(offsets[5]).toBe(24 + 4 * 28);
    const range = visibleRange(offsets, offsets[20]!, 100, 0);
    expect(range.start).toBe(20);
    expect(range.padTop).toBe(offsets[20]);
  });

  it("clamps past the end and copes with an empty list", () => {
    const offsets = rowOffsets(10, 28);
    const range = visibleRange(offsets, 10_000, 560, 2);
    expect(range.end).toBe(10);
    expect(range.padBottom).toBe(0);
    expect(visibleRange(rowOffsets(0, 28), 0, 560, 2)).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0, total: 0 });
  });
});
