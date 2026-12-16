/**
 * Chart choice is a rule, not a taste (spec 2797 → Component registry). The
 * kernel describes the data; this picks the block; the validator enforces it.
 */
export type ChartFacts =
  | { intent: "over-time"; periods: number; series: number }
  | { intent: "per-category"; categories: number }
  | { intent: "parts-of-whole"; parts: number }
  | { intent: "parts-over-time"; periods: number }
  | { intent: "ranked"; categories: number }
  | { intent: "against-target" }
  | { intent: "daily-activity"; periods: number }
  | { intent: "two-measures" }
  | { intent: "stages" }
  | { intent: "trend-beside-number" };

export const LINE_MIN_PERIODS = 8;
export const DONUT_MAX_PARTS = 6;

export function chooseChart(facts: ChartFacts): string {
  switch (facts.intent) {
    case "over-time":
      if (facts.periods < LINE_MIN_PERIODS) return "chart.bar";
      return facts.series > 1 ? "chart.line" : "chart.area";
    case "per-category":
      return "chart.bar";
    case "parts-of-whole":
      if (facts.parts < 2) return "stat";
      return facts.parts <= DONUT_MAX_PARTS ? "chart.donut" : "chart.rank";
    case "parts-over-time":
      return "chart.stacked";
    case "ranked":
      return "chart.rank";
    case "against-target":
      return "chart.bullet";
    case "daily-activity":
      return "chart.heatmap";
    case "two-measures":
      return "chart.scatter";
    case "stages":
      return "chart.funnel";
    case "trend-beside-number":
      return "chart.spark";
  }
}
