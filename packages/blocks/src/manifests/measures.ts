/** More charts (stack F2): manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { FieldSchema, FormatSchema } from "#blocks/format";
import { PartsProps, ROWS, TimeRows } from "#blocks/manifests/chart";

const Title = z.string().max(40).default("");

export const StackedProps = z.object({
  label: Title,
  x: FieldSchema.default("date"),
  series: FieldSchema.default("series"),
  y: FieldSchema.default("value"),
  format: FormatSchema.optional(),
});

export const chartStackedManifest = blockManifest({
  type: "chart.stacked",
  version: 1,
  category: "chart",
  summary: "Stacked bars: parts of a whole for each period, with a legend.",
  props: StackedProps,
  binds: { rows: ROWS },
  events: {},
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["parts of a whole over time, such as hours per project each day"],
  avoid: ["parts of one whole: use chart.donut", "one quantity over time: use chart.line or chart.bar"],
  examples: [{ prompt: "Agent time by project this week", node: { id: "n_time", type: "chart.stacked", props: { label: "Agent time by project", x: "day", series: "project", y: "hours" }, bind: { rows: "agentTime" } } }],
  empty: "No data to chart yet",
  a11y: { role: "img", label: "Stacked chart" },
  copy: ["label"],
});

export const chartFunnelManifest = blockManifest({
  type: "chart.funnel",
  version: 1,
  category: "chart",
  summary: "Ordered stages with how many reached each one, narrowing as they drop off.",
  props: PartsProps,
  binds: { rows: ROWS },
  events: {},
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["ordered stages with drop-off, such as visits to sign-ups"],
  avoid: ["categories with no order: use chart.rank"],
  examples: [{ prompt: "From visit to published", node: { id: "n_funnel", type: "chart.funnel", props: { label: "stage", value: "people", format: "number" }, bind: { rows: "funnel" } } }],
  empty: "No stages yet",
  a11y: { role: "list", label: "Funnel" },
  copy: ["title"],
});

export const chartHeatmapManifest = blockManifest({
  type: "chart.heatmap",
  version: 1,
  category: "chart",
  summary: "A grid of days, one column per week, shaded by how much happened each day.",
  props: z.object({ label: Title, weeks: z.int().min(4).max(53).default(26) }),
  binds: { rows: TimeRows },
  events: {},
  size: { minSpan: 4, idealSpan: 6, minHeight: 2 },
  use: ["daily activity over months"],
  avoid: ["a few periods: use chart.bar"],
  examples: [{ prompt: "Days I shipped something", node: { id: "n_streak", type: "chart.heatmap", props: { label: "Days you shipped something" }, bind: { rows: "commits | bucket:day,at | count" } } }],
  empty: "No activity yet",
  a11y: { role: "img", label: "Activity by day" },
  copy: ["label"],
});

export const TargetProps = z.object({
  label: FieldSchema.default("label"),
  value: FieldSchema.default("value"),
  max: FieldSchema.default("max"),
  format: FormatSchema.optional(),
  title: Title,
});

export const chartRingManifest = blockManifest({
  type: "chart.ring",
  version: 1,
  category: "chart",
  summary: "Up to four rings, each filled to its value's share of its maximum.",
  props: TargetProps,
  binds: { rows: ROWS },
  events: {},
  size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
  use: ["a few goals, each against its own maximum"],
  avoid: ["a target with an overrun to show: use chart.bullet", "parts of a whole: use chart.donut"],
  examples: [{ prompt: "My goals this week", node: { id: "n_goals", type: "chart.ring", props: { title: "this week" }, bind: { rows: "goals" } } }],
  empty: "No goals yet",
  a11y: { role: "img", label: "Goal" },
  copy: ["title"],
});

export const chartBulletManifest = blockManifest({
  type: "chart.bullet",
  version: 1,
  category: "chart",
  summary: "Bars of actual values with a marker at each target; overruns are flagged.",
  props: z.object({
    label: FieldSchema.default("label"),
    value: FieldSchema.default("value"),
    target: FieldSchema.default("target"),
    format: FormatSchema.optional(),
    goal: z.enum(["under", "over"]).default("under"),
    title: Title,
  }),
  binds: { rows: ROWS },
  events: {},
  size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
  use: ["actual against a target, such as spend against budget"],
  avoid: ["a share with no target: use progress"],
  examples: [{ prompt: "Spending against my budgets", node: { id: "n_targets", type: "chart.bullet", props: { label: "category", value: "spent", target: "budget", format: "currency:EUR" }, bind: { rows: "budgets" } } }],
  empty: "No targets yet",
  a11y: { role: "list", label: "Against target" },
  copy: ["title"],
});

export const chartScatterManifest = blockManifest({
  type: "chart.scatter",
  version: 1,
  category: "chart",
  summary: "A dot per item placed by two measures, coloured by an optional group.",
  props: z.object({ label: Title, x: FieldSchema.default("x"), y: FieldSchema.default("y"), series: FieldSchema.optional() }),
  binds: { rows: ROWS },
  events: {},
  size: { minSpan: 4, idealSpan: 8, minHeight: 3 },
  use: ["two measures per item, such as time spent against tasks closed"],
  avoid: ["one measure over time: use chart.line"],
  examples: [{ prompt: "Time spent against tasks closed", node: { id: "n_scatter", type: "chart.scatter", props: { label: "Time spent vs tasks closed", x: "hours", y: "tasks" }, bind: { rows: "days" } } }],
  empty: "No points yet",
  a11y: { role: "img", label: "Scatter chart" },
  copy: ["label"],
});

export const chartNumberManifest = blockManifest({
  type: "chart.number",
  version: 1,
  category: "chart",
  summary: "One large figure that counts up to its bound value.",
  props: z.object({ label: Title, format: FormatSchema.optional(), caption: z.string().max(60).optional() }),
  binds: { value: { kind: "number" } },
  events: {},
  size: { minSpan: 2, idealSpan: 3, minHeight: 2 },
  use: ["a hero figure, such as the month's total"],
  avoid: ["a figure with history: use stat.trend"],
  examples: [{ prompt: "My total this month, big", node: { id: "n_total", type: "chart.number", props: { label: "Spent in December", format: "currency:EUR" }, bind: { value: "spend | sum:amount" } } }],
  empty: "No figure yet",
  a11y: { role: "group", label: "Figure" },
  copy: ["label", "caption"],
});
