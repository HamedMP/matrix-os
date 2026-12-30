// Spec 2797 → "Chart choice is a rule, not a taste". Fault caught: a chart
// picked by taste instead of data shape (a donut with 12 slices, a line with
// three points). The validator in A6 calls the same function.
import { describe, expect, it } from "vitest";
import { chooseChart } from "../../../packages/blocks/src/index";

describe("chart choice by data shape", () => {
  it.each([
    [{ intent: "over-time", periods: 12, series: 3 }, "chart.line"],
    [{ intent: "over-time", periods: 12, series: 1 }, "chart.area"],
    [{ intent: "over-time", periods: 5, series: 1 }, "chart.bar"],
    [{ intent: "per-category", categories: 4 }, "chart.bar"],
    [{ intent: "parts-of-whole", parts: 2 }, "chart.donut"],
    [{ intent: "parts-of-whole", parts: 6 }, "chart.donut"],
    [{ intent: "parts-of-whole", parts: 7 }, "chart.rank"],
    [{ intent: "parts-over-time", periods: 6 }, "chart.stacked"],
    [{ intent: "ranked", categories: 10 }, "chart.rank"],
    [{ intent: "against-target" }, "chart.bullet"],
    [{ intent: "daily-activity", periods: 120 }, "chart.heatmap"],
    [{ intent: "two-measures" }, "chart.scatter"],
    [{ intent: "stages" }, "chart.funnel"],
    [{ intent: "trend-beside-number" }, "chart.spark"],
  ] as const)("%j → %s", (facts, expected) => {
    expect(chooseChart(facts)).toBe(expected);
  });

  it("refuses a parts-of-whole chart with fewer than two parts", () => {
    expect(chooseChart({ intent: "parts-of-whole", parts: 1 })).toBe("stat");
  });
});
