/** Series charts: chart.line, chart.area, chart.bar and chart.spark. SVG, tokens only. */
import type { ReactNode } from "react";
import { z } from "zod/v4";
import { defineBlock, type BlockManifest } from "../manifest.js";
import { FieldSchema, FormatSchema, formatValue, rowsOf } from "../format.js";
import { label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

const SERIES_COLORS = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)"];
const MAX_POINTS = 400;
const W = 320;
const H = 120;

const TimeRows = { kind: "rows", of: { kind: "record", fields: { date: { kind: "date" }, value: { kind: "number" } } } } as const;

const ChartProps = z.object({
  label: z.string().max(40).default(""),
  x: FieldSchema.default("date"),
  y: FieldSchema.default("value"),
  series: FieldSchema.optional(),
  format: FormatSchema.optional(),
});
type ChartProps = z.infer<typeof ChartProps>;

interface Point {
  x: string;
  y: number;
}

function points(rows: Record<string, unknown>[], props: ChartProps): Map<string, Point[]> {
  const groups = new Map<string, Point[]>();
  for (const row of rows) {
    const y = row[props.y];
    if (typeof y !== "number" || !Number.isFinite(y)) continue;
    const key = props.series ? String(row[props.series] ?? "") : "";
    if (!groups.has(key) && groups.size >= SERIES_COLORS.length) continue;
    const list = groups.get(key) ?? [];
    list.push({ x: String(row[props.x] ?? ""), y });
    groups.set(key, list);
  }
  return groups;
}

function summary(props: ChartProps, all: Point[], format: string | undefined, locale: { locale: string; timeZone: string }): string {
  if (all.length === 0) return props.label || "Chart";
  const first = formatValue(all[0]!.y, format, locale);
  const last = formatValue(all[all.length - 1]!.y, format, locale);
  return `${props.label || "Chart"}: ${all.length} points, from ${first} to ${last}`;
}

function Frame({ props, title, children }: { props: ChartProps; title: string; children: ReactNode }) {
  return (
    <figure style={{ ...surface, margin: 0, display: "grid", gap: "var(--space)" }}>
      {props.label ? <figcaption style={label}>{props.label}</figcaption> : null}
      <svg role="img" aria-label={title} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: "100%", height: H, overflow: "visible" }}>
        {children}
      </svg>
    </figure>
  );
}

function scale(values: number[]): (value: number) => number {
  const min = Math.min(0, ...values);
  const range = Math.max(...values) - min || 1;
  return (value) => H - ((value - min) / range) * (H - 8);
}

function linePath(list: Point[], y: (value: number) => number): string {
  return list.map((point, index) => `${index === 0 ? "M" : "L"}${((index / Math.max(list.length - 1, 1)) * W).toFixed(1)} ${y(point.y).toFixed(1)}`).join(" ");
}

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
  };
}

function Lines({ props, data, area }: { props: ChartProps; data: Record<string, unknown>; area: boolean }) {
  const theme = useBlockTheme();
  const groups = [...points(rowsOf(data.rows, MAX_POINTS), props).values()];
  const all = groups.flat();
  const y = scale(all.map((point) => point.y));
  return (
    <Frame props={props} title={summary(props, all, props.format, theme)}>
      {groups.map((list, index) => {
        const color = SERIES_COLORS[index % SERIES_COLORS.length]!;
        const path = linePath(list, y);
        return (
          <g key={color}>
            {area && index === 0 ? <path d={`${path} L${W} ${H} L0 ${H} Z`} fill={color} fillOpacity={0.16} stroke="none" /> : null}
            <path d={path} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </g>
        );
      })}
    </Frame>
  );
}

export const chartLine = defineBlock({
  manifest: manifestFor("chart.line", "Lines for one quantity over 8 or more periods, one line per series.", ["several series over 8 or more periods"], ["fewer than 8 periods: use chart.bar", "one series that is a total: use chart.area"], 4),
  Component: ({ props, data }) => <Lines props={props} data={data} area={false} />,
});

export const chartArea = defineBlock({
  manifest: manifestFor("chart.area", "A filled line for one total over 8 or more periods.", ["one total over 8 or more periods"], ["several series: use chart.line", "fewer than 8 periods: use chart.bar"], 4),
  Component: ({ props, data }) => <Lines props={props} data={data} area />,
});

export const chartBar = defineBlock({
  manifest: manifestFor("chart.bar", "Bars for a few periods, or one value per category.", ["fewer than 8 periods", "one value per category"], ["8 or more periods: use chart.line or chart.area", "parts of a whole: use chart.donut"], 3),
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const list = [...points(rowsOf(data.rows, 60), props).values()][0] ?? [];
    const y = scale(list.map((point) => point.y));
    const slot = W / Math.max(list.length, 1);
    return (
      <Frame props={props} title={summary(props, list, props.format, theme)}>
        {list.map((point, index) => (
          <rect key={`${point.x}-${index}`} x={index * slot + slot * 0.15} width={slot * 0.7} y={y(point.y)} height={Math.max(H - y(point.y), 1)} rx={3} fill="var(--c1)" />
        ))}
      </Frame>
    );
  },
});

export const chartSpark = defineBlock({
  manifest: {
    ...manifestFor("chart.spark", "A tiny line beside a figure, with no axes.", ["a trend next to a number"], ["a chart the owner reads on its own: use chart.line"], 2),
    size: { minSpan: 2, idealSpan: 3, minHeight: 1 },
  },
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const list = [...points(rowsOf(data.rows, MAX_POINTS), props).values()][0] ?? [];
    const y = scale(list.map((point) => point.y));
    return (
      <svg role="img" aria-label={summary(props, list, props.format, theme)} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: "100%", height: 32 }}>
        <path d={linePath(list, y)} fill="none" stroke="var(--ac)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      </svg>
    );
  },
});
