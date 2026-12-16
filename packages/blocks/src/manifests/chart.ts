/** Charts: manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest, type BlockManifest } from "#blocks/manifest";
import { FieldSchema, FormatSchema } from "#blocks/format";

export const TimeRows = { kind: "rows", of: { kind: "record", fields: { date: { kind: "date" }, value: { kind: "number" } } } } as const;

export const ChartProps = z.object({
  label: z.string().max(40).default(""),
  x: FieldSchema.default("date"),
  y: FieldSchema.default("value"),
  series: FieldSchema.optional(),
  format: FormatSchema.optional(),
});
export type ChartProps = z.infer<typeof ChartProps>;

function manifestFor(type: string, summaryText: string, use: string[], avoid: string[], minSpan: number): BlockManifest<ChartProps> {
  return {
    type,
    version: 1,
    category: "chart",
    summary: summaryText,
    props: ChartProps,
    binds: { rows: type === "chart.bar" ? { kind: "rows", of: { kind: "any" } } : TimeRows },
    events: {},
    size: { minSpan, idealSpan: Math.max(minSpan, 6), minHeight: 3 },
    use,
    avoid,
    examples: [{ prompt: "How my spending moved", node: { id: "n_trend", type, props: { label: "Spend", format: "currency:EUR" }, bind: { rows: "spend | bucket:day,date | sum:amount" } } }],
    empty: "No data to chart yet",
    a11y: { role: "img", label: "Chart" },
    copy: ["label"],
  };
}

export const PartsProps = z.object({
  label: FieldSchema.default("label"),
  value: FieldSchema.default("value"),
  title: z.string().max(40).default(""),
  format: FormatSchema.optional(),
});
export type PartsProps = z.infer<typeof PartsProps>;

export const ROWS = { kind: "rows", of: { kind: "any" } } as const;

export const chartSparkManifest = blockManifest({
    ...manifestFor("chart.spark", "A tiny line beside a figure, with no axes.", ["a trend next to a number"], ["a chart the owner reads on its own: use chart.line"], 2),
    size: { minSpan: 2, idealSpan: 3, minHeight: 1 },
  });

export const chartDonutManifest = blockManifest({
    type: "chart.donut",
    version: 1,
    category: "chart",
    summary: "A ring split into 2 to 6 parts of a whole, with a labelled legend.",
    props: PartsProps,
    binds: { rows: ROWS },
    events: {},
    size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
    use: ["2 to 6 parts adding to a whole"],
    avoid: ["more than 6 parts: use chart.rank", "parts changing over time: use chart.stacked"],
    examples: [{ prompt: "Where my money went", node: { id: "n_cats", type: "chart.donut", props: { label: "category", value: "amount", format: "currency:EUR" }, bind: { rows: "byCategory" } } }],
    empty: "No parts to show yet",
    a11y: { role: "img", label: "Parts of a whole" },
    copy: ["title"],
  });

export const chartRankManifest = blockManifest({
    type: "chart.rank",
    version: 1,
    category: "chart",
    summary: "Ranked horizontal bars, largest first, each with its label and value.",
    props: PartsProps.extend({ max: z.int().min(1).max(20).default(10) }),
    binds: { rows: ROWS },
    events: {},
    size: { minSpan: 3, idealSpan: 6, minHeight: 3 },
    use: ["ranked categories", "parts of a whole with more than 6 parts"],
    avoid: ["2 to 6 parts of a whole: use chart.donut"],
    examples: [{ prompt: "Top merchants this month", node: { id: "n_top", type: "chart.rank", props: { label: "merchant", value: "amount", format: "currency:EUR" }, bind: { rows: "byMerchant" } } }],
    empty: "Nothing to rank yet",
    a11y: { role: "list", label: "Ranking" },
    copy: ["title"],
  });

export const chartLineManifest = manifestFor("chart.line", "Lines for one quantity over 8 or more periods, one line per series.", ["several series over 8 or more periods"], ["fewer than 8 periods: use chart.bar", "one series that is a total: use chart.area"], 4);

export const chartAreaManifest = manifestFor("chart.area", "A filled line for one total over 8 or more periods.", ["one total over 8 or more periods"], ["several series: use chart.line", "fewer than 8 periods: use chart.bar"], 4);

export const chartBarManifest = manifestFor("chart.bar", "Bars for a few periods, or one value per category.", ["fewer than 8 periods", "one value per category"], ["8 or more periods: use chart.line or chart.area", "parts of a whole: use chart.donut"], 3);
