/** Single figures: stat and stat.trend. The figure always comes from a binding. */
import { z } from "zod/v4";
import { defineBlock } from "../manifest.js";
import { FormatSchema, formatValue, rowsOf } from "../format.js";
import { figure, label, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

const StatProps = z.object({ label: z.string().max(40).default(""), format: FormatSchema.optional(), caption: z.string().max(60).optional() });

export const stat = defineBlock({
  manifest: {
    type: "stat",
    version: 1,
    category: "data",
    summary: "One figure with a label, such as a total or a count.",
    props: StatProps,
    binds: { value: { kind: "any" } },
    events: {},
    size: { minSpan: 2, idealSpan: 3, minHeight: 2 },
    use: ["a single total, count or status figure"],
    avoid: ["a figure with history: use stat.trend", "more than four figures in a row: use keyvalue"],
    examples: [{ prompt: "How many agents are running", node: { id: "n_running", type: "stat", props: { label: "Agents running" }, bind: { value: "agents | filter:status=working | count" } } }],
    empty: "No figure yet",
    a11y: { role: "group", label: "Figure" },
  },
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
  manifest: {
    type: "stat.trend",
    version: 1,
    category: "data",
    summary: "A figure with a small line of its recent history.",
    props: StatProps,
    binds: { value: { kind: "any" }, series: { kind: "rows", of: { kind: "record", fields: { date: { kind: "date" }, value: { kind: "number" } } } } },
    events: {},
    size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
    use: ["a total with how it moved over time"],
    avoid: ["fewer than two points of history: use stat"],
    examples: [{
      prompt: "What I spent this month and how it moved",
      node: { id: "n_spent", type: "stat.trend", props: { label: "Spent in December", format: "currency:EUR" }, bind: { value: "spend | sum:amount", series: "spend | bucket:day,date | sum:amount" } },
    }],
    empty: "No figure yet",
    a11y: { role: "group", label: "Figure with trend" },
  },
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
