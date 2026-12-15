/** Series charts: chart.line, chart.area, chart.bar and chart.spark. SVG, tokens only. */
import type { ReactNode } from "react";
import { chartLineManifest, chartAreaManifest, chartBarManifest, chartSparkManifest, type ChartProps } from "../manifests/chart.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowsOf } from "../format.js";
import { label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

const SERIES_COLORS = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)"];
const MAX_POINTS = 400;
const W = 320;
const H = 120;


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
  manifest: chartLineManifest,
  Component: ({ props, data }) => <Lines props={props} data={data} area={false} />,
});

export const chartArea = defineBlock({
  manifest: chartAreaManifest,
  Component: ({ props, data }) => <Lines props={props} data={data} area />,
});

export const chartBar = defineBlock({
  manifest: chartBarManifest,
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
  manifest: chartSparkManifest,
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
