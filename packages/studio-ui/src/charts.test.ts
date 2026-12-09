import { describe, expect, it } from "vitest";
import { niceTicks } from "./components/charts";

// The AI usage chart's left axis must cover the highest day with round, readable steps ($0 / $200 / $400 / $600).
describe("niceTicks", () => {
  it("covers the peak with round steps", () => {
    expect(niceTicks(540)).toEqual([0, 200, 400, 600]);
    expect(niceTicks(3000)).toEqual([0, 1000, 2000, 3000]);
    expect(niceTicks(7)).toEqual([0, 2.5, 5, 7.5]);
  });

  it("draws a single baseline when there is nothing to show", () => {
    expect(niceTicks(0)).toEqual([0]);
    expect(niceTicks(Number.NaN)).toEqual([0]);
  });
});
