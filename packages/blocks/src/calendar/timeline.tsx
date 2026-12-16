/** timeline: entries in time order, each with its formatted time and a dot. */
import { timelineManifest } from "../manifests/calendar.js";
import { StatusSchema } from "../manifests/data.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label, quiet, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorAt, text } from "../values.js";

function stamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.length <= 64) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Number.POSITIVE_INFINITY;
}

export const timeline = defineBlock({
  manifest: timelineManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const rows = rowsOf(data.rows, props.max)
      .map((row, index) => ({ row, index, at: stamp(row[props.time]) }))
      .sort((a, b) => a.at - b.at || a.index - b.index);
    return (
      <ol aria-label={props.label || "Timeline"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        {rows.map(({ row, index }, position) => {
          const status = props.status ? StatusSchema.safeParse(row[props.status]) : undefined;
          const dot = status?.success ? `var(--status-${status.data})` : colorAt(index);
          return (
            <li key={rowKey(row, index)} style={{ display: "grid", gridTemplateColumns: "12px minmax(0, 1fr)", gap: "calc(var(--space) * 1.5)" }}>
              <span aria-hidden style={{ display: "grid", justifyItems: "center", gridTemplateRows: "auto 1fr", paddingTop: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 4, background: dot }} />
                {position < rows.length - 1 ? <span style={{ width: 1, background: "var(--ln2)", marginTop: 4 }} /> : null}
              </span>
              <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
                <span style={{ ...label, fontSize: 12, fontVariantNumeric: "tabular-nums" }}>{formatValue(row[props.time], props.timeFormat, theme)}</span>
                <span>{text(row[props.title])}</span>
                {props.detail ? <span style={quiet}>{text(row[props.detail], 300)}</span> : null}
              </span>
            </li>
          );
        })}
      </ol>
    );
  },
});
