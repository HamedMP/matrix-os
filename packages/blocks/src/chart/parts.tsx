/** Parts of a whole: chart.donut (2 to 6 parts) and chart.rank (ranked categories). */
import { chartDonutManifest, chartRankManifest, type PartsProps } from "../manifests/chart.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowsOf } from "../format.js";
import { DONUT_MAX_PARTS } from "./choice.js";
import { label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

const COLORS = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)"];


interface Part {
  name: string;
  value: number;
}

function parts(data: Record<string, unknown>, props: PartsProps, max: number): Part[] {
  return rowsOf(data.rows, 200)
    .map((row) => ({ name: String(row[props.label] ?? ""), value: row[props.value] }))
    .filter((part): part is Part => typeof part.value === "number" && Number.isFinite(part.value) && part.value >= 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, max);
}

export const chartDonut = defineBlock({
  manifest: chartDonutManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const list = parts(data, props, DONUT_MAX_PARTS);
    const total = list.reduce((sum, part) => sum + part.value, 0) || 1;
    const circumference = 2 * Math.PI * 40;
    const arcs = list.map((part, index) => {
      const length = (part.value / total) * circumference;
      const before = list.slice(0, index).reduce((sum, previous) => sum + (previous.value / total) * circumference, 0);
      return { part, color: COLORS[index], length, offset: before };
    });
    return (
      <figure style={{ ...surface, margin: 0, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "calc(var(--space) * 2)" }}>
        <svg role="img" aria-label={`${props.title || "Parts"}: ${list.length} parts`} viewBox="0 0 100 100" width={112} height={112} style={{ transform: "rotate(-90deg)", flex: "none" }}>
          {arcs.map((arc) => (
            <circle key={arc.part.name} cx={50} cy={50} r={40} fill="none" stroke={arc.color} strokeWidth={16} strokeDasharray={`${arc.length} ${circumference - arc.length}`} strokeDashoffset={-arc.offset} />
          ))}
        </svg>
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6, flex: 1, minWidth: 140 }}>
          {list.map((part, index) => (
            <li key={part.name} style={{ display: "flex", alignItems: "center", gap: "var(--space)" }}>
              <span aria-hidden style={{ width: 10, height: 10, borderRadius: 3, background: COLORS[index], flex: "none" }} />
              <span style={{ flex: 1 }}>{part.name}</span>
              <span style={{ ...label, fontVariantNumeric: "tabular-nums" }}>{formatValue(part.value, props.format, theme)}</span>
            </li>
          ))}
        </ul>
      </figure>
    );
  },
});

export const chartRank = defineBlock({
  manifest: chartRankManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const list = parts(data, props, props.max);
    const top = list[0]?.value || 1;
    return (
      <ol aria-label={props.title || "Ranking"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gap: "var(--space)" }}>
        {list.map((part) => (
          <li key={part.name} style={{ display: "grid", gap: 4 }}>
            <span style={{ display: "flex", justifyContent: "space-between", gap: "var(--space)" }}>
              <span>{part.name}</span>
              <span style={{ ...label, fontVariantNumeric: "tabular-nums" }}>{formatValue(part.value, props.format, theme)}</span>
            </span>
            <span aria-hidden style={{ display: "block", height: 6, borderRadius: 3, background: "var(--s3)" }}>
              <span style={{ display: "block", height: 6, borderRadius: 3, width: `${(part.value / top) * 100}%`, background: "var(--c1)" }} />
            </span>
          </li>
        ))}
      </ol>
    );
  },
});
