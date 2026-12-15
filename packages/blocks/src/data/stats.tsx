/** Single figures: stat and stat.trend. The figure always comes from a binding. */
import { statManifest, statTrendManifest } from "../manifests/data.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowsOf } from "../format.js";
import { figure, label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

export const stat = defineBlock({
  manifest: statManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    return (
      <div role="group" aria-label={props.label || "Figure"} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        {props.label ? <p style={label}>{props.label}</p> : null}
        <p style={figure}>{formatValue(data.value, props.format, theme)}</p>
        {props.caption ? <p style={label}>{props.caption}</p> : null}
      </div>
    );
  },
});

function sparkPath(values: number[], width: number, height: number): string {
  if (values.length < 2) return "";
  const min = Math.min(...values);
  const range = Math.max(...values) - min || 1;
  return values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * width;
      const y = height - ((value - min) / range) * height;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

export const statTrend = defineBlock({
  manifest: statTrendManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const values = rowsOf(data.series, 400).map((row) => row.value).filter((value): value is number => typeof value === "number");
    const path = sparkPath(values, 120, 32);
    return (
      <div role="group" aria-label={props.label || "Figure with trend"} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        {props.label ? <p style={label}>{props.label}</p> : null}
        <div style={{ display: "flex", alignItems: "end", justifyContent: "space-between", gap: "var(--space)" }}>
          <p style={figure}>{formatValue(data.value, props.format, theme)}</p>
          {path ? (
            <svg aria-hidden width={120} height={32} viewBox="0 0 120 32" style={{ overflow: "visible", flex: "none" }}>
              <path d={path} fill="none" stroke="var(--ac)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : null}
        </div>
      </div>
    );
  },
});
