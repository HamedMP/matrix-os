/** chart.stacked, chart.scatter and chart.heatmap. SVG, tokens only, with a text summary for assistive tech. */
import { chartHeatmapManifest, chartScatterManifest, chartStackedManifest } from "../manifests/measures.js";
import { defineBlock } from "../manifest.js";
import { rowKey, rowsOf } from "../format.js";
import { label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorAt, num, text } from "../values.js";
import { addDays, dayOf, weekStart } from "../calendar/dates.js";

const MAX_PERIODS = 60;
const MAX_SERIES = 6;
const W = 320;
const H = 120;

export const chartStacked = defineBlock({
  manifest: chartStackedManifest,
  Component: ({ props, data }) => {
    const periods = new Map<string, Map<string, number>>();
    const known = new Set<string>();
    for (const row of rowsOf(data.rows, 2000)) {
      const value = num(row[props.y]);
      if (value === null || value < 0) continue;
      const x = text(row[props.x], 40);
      const name = text(row[props.series], 40);
      if (!known.has(name)) {
        if (known.size >= MAX_SERIES) continue;
        known.add(name);
      }
      if (!periods.has(x) && periods.size >= MAX_PERIODS) continue;
      const parts = periods.get(x) ?? new Map<string, number>();
      parts.set(name, (parts.get(name) ?? 0) + value);
      periods.set(x, parts);
    }
    const series = [...known];
    const columns = [...periods.entries()];
    const top = Math.max(...columns.map(([, parts]) => [...parts.values()].reduce((sum, value) => sum + value, 0)), 1);
    const slot = W / Math.max(columns.length, 1);
    return (
      <figure style={{ ...surface, margin: 0, display: "grid", gap: "var(--space)" }}>
        {props.label ? <figcaption style={label}>{props.label}</figcaption> : null}
        <svg role="img" aria-label={`${props.label || "Chart"}: ${columns.length} periods, ${series.length} parts`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: "100%", height: H }}>
          {columns.map(([x, parts], index) => {
            let base = H;
            return series.map((name, seriesIndex) => {
              const value = parts.get(name) ?? 0;
              if (value === 0) return null;
              const height = (value / top) * (H - 4);
              base -= height;
              return <rect key={`${x}|${name}`} x={index * slot + slot * 0.2} width={slot * 0.6} y={base} height={Math.max(height - 1, 1)} rx={2} fill={colorAt(seriesIndex)} />;
            });
          })}
        </svg>
        <div aria-hidden style={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(columns.length, 1)}, minmax(0, 1fr))`, ...label, fontSize: 11, textAlign: "center" }}>
          {columns.map(([x]) => <span key={x}>{x}</span>)}
        </div>
        <ul aria-label="Legend" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: "calc(var(--space) * 1.5)" }}>
          {series.map((name, index) => (
            <li key={name} style={{ ...label, fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: colorAt(index) }} />
              {name}
            </li>
          ))}
        </ul>
      </figure>
    );
  },
});

export const chartScatter = defineBlock({
  manifest: chartScatterManifest,
  Component: ({ props, data }) => {
    const groups = new Map<string, number>();
    const points = rowsOf(data.rows, 1000).flatMap((row, index) => {
      const x = num(row[props.x]);
      const y = num(row[props.y]);
      if (x === null || y === null) return [];
      const group = props.series ? text(row[props.series], 40) : "";
      if (!groups.has(group) && groups.size < MAX_SERIES) groups.set(group, groups.size);
      return [{ key: rowKey(row, index), x, y, color: colorAt(groups.get(group) ?? 0) }];
    });
    const span = (values: number[]) => {
      const min = Math.min(...values);
      return { min, range: Math.max(...values) - min || 1 };
    };
    const xs = span(points.map((point) => point.x));
    const ys = span(points.map((point) => point.y));
    return (
      <figure style={{ ...surface, margin: 0, display: "grid", gap: "var(--space)" }}>
        {props.label ? <figcaption style={label}>{props.label}</figcaption> : null}
        <svg role="img" aria-label={`${props.label || "Chart"}: ${points.length} points`} viewBox={`0 0 ${W} ${H + 16}`} style={{ width: "100%", height: "auto", overflow: "visible" }}>
          {[0.25, 0.5, 0.75].map((line) => <line key={line} x1={0} x2={W} y1={8 + line * H} y2={8 + line * H} stroke="var(--ln)" />)}
          {points.map((point) => (
            <circle key={point.key} cx={8 + ((point.x - xs.min) / xs.range) * (W - 16)} cy={8 + H - ((point.y - ys.min) / ys.range) * H} r={4} fill={point.color} />
          ))}
        </svg>
      </figure>
    );
  },
});

const LEVELS = [0, 0.3, 0.5, 0.75, 1];
const CELL = 10;
const GAP = 2;

export const chartHeatmap = defineBlock({
  manifest: chartHeatmapManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const totals = new Map<string, number>();
    for (const row of rowsOf(data.rows, 2000)) {
      const day = dayOf(row.date, theme);
      const value = num(row.value);
      if (day && value !== null) totals.set(day, (totals.get(day) ?? 0) + value);
    }
    const days = [...totals.keys()].sort();
    const last = days[days.length - 1];
    if (!last) return <p style={{ ...surface, ...label }}>{props.label || "Activity"}</p>;
    const earliest = weekStart(addDays(last, -(props.weeks * 7 - 1)));
    const first = days[0]! < earliest ? earliest : weekStart(days[0]!);
    const cells: Array<{ day: string; value: number }> = [];
    for (let day = first; day <= last; day = addDays(day, 1)) cells.push({ day, value: totals.get(day) ?? 0 });
    const top = Math.max(...cells.map((cell) => cell.value), 1);
    const active = cells.filter((cell) => cell.value > 0).length;
    const columns = Math.ceil(cells.length / 7);
    return (
      <figure style={{ ...surface, margin: 0, display: "grid", gap: "var(--space)" }}>
        {props.label ? <figcaption style={label}>{props.label}</figcaption> : null}
        <svg role="img" aria-label={`${props.label || "Activity"}: ${cells.length} days, ${active} active`} viewBox={`0 0 ${columns * (CELL + GAP)} ${7 * (CELL + GAP)}`} style={{ width: "100%", maxWidth: columns * 18, height: "auto" }}>
          {cells.map((cell, index) => {
            const level = cell.value > 0 ? Math.max(1, Math.ceil((cell.value / top) * 4)) : 0;
            return (
              <rect
                key={cell.day}
                data-day={cell.day}
                x={Math.floor(index / 7) * (CELL + GAP)}
                y={(index % 7) * (CELL + GAP)}
                width={CELL}
                height={CELL}
                rx={2}
                fill={level === 0 ? "var(--s3)" : "var(--ac)"}
                fillOpacity={level === 0 ? 1 : LEVELS[level]}
              />
            );
          })}
        </svg>
      </figure>
    );
  },
});
