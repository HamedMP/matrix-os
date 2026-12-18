/** Row blocks: list, table and feed. Selectable rows are real buttons with 44 px targets. */
import { listManifest, tableManifest, feedManifest } from "../manifests/data.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label, quiet, rowButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** Fields that name a row, tried when the chosen main field is missing, so rows are never drawn blank. */
const NAME_FIELDS = ["title", "name", "label", "subject", "slug", "id"];

function mainText(row: Record<string, unknown>, field: string): string {
  return text(row[field]) || NAME_FIELDS.map((name) => text(row[name])).find(Boolean) || "";
}

export const list = defineBlock({
  manifest: listManifest,
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    const selectable = Boolean(node.actions?.rowSelect);
    return (
      <ul role="list" aria-label={props.label || "List"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gap: 2 }}>
        {rowsOf(data.rows, props.max).map((row, index) => {
          const main = mainText(row, props.primary);
          const content = (
            <>
              <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{main}</span>
                {props.secondary ? <span style={{ ...label, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text(row[props.secondary])}</span> : null}
              </span>
              {props.meta ? <span style={label}>{formatValue(row[props.meta], props.metaFormat, theme)}</span> : null}
            </>
          );
          return (
            <li key={rowKey(row, index)}>
              {selectable ? (
                <button type="button" aria-label={main || "Open item"} style={rowButton} onClick={() => emit("rowSelect", { row })}>
                  {content}
                </button>
              ) : (
                <div style={{ ...rowButton, cursor: "default" }}>{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    );
  },
});

export const table = defineBlock({
  manifest: tableManifest,
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    const rows = rowsOf(data.rows, props.max);
    const columns = props.columns.length > 0 ? props.columns : Object.keys(rows[0] ?? {}).slice(0, 6).map((field) => ({ field, align: "start" as const }));
    const selectable = Boolean(node.actions?.rowSelect);
    const cell = { padding: "calc(var(--space) * 1.25) var(--space)", borderBottom: "1px solid var(--ln)" };
    return (
      <div style={{ ...surface, overflowX: "auto" }}>
        <table aria-label={props.label || "Table"} style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.field} scope="col" style={{ ...cell, ...label, textAlign: column.align, fontWeight: 400 }}>
                  {"label" in column && column.label ? column.label : column.field}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={rowKey(row, index)}>
                {columns.map((column, columnIndex) => {
                  const value = formatValue(row[column.field], "format" in column ? column.format : undefined, theme);
                  return (
                    <td key={column.field} style={{ ...cell, textAlign: column.align, fontVariantNumeric: "tabular-nums" }}>
                      {selectable && columnIndex === 0 ? (
                        <button type="button" aria-label={`Open ${value || "row"}`} style={{ ...rowButton, padding: 0 }} onClick={() => emit("rowSelect", { row })}>
                          {value}
                        </button>
                      ) : (
                        value
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  },
});

export const feed = defineBlock({
  manifest: feedManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const rows = rowsOf(data.rows, props.max);
    return (
      <div role="feed" aria-label={props.label || "Activity"} aria-busy={false} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        {rows.map((row, index) => (
          <article key={rowKey(row, index)} aria-posinset={index + 1} aria-setsize={rows.length} style={{ display: "grid", gap: 2 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space)" }}>
              <span>{text(row[props.title])}</span>
              {props.time ? <span style={label}>{formatValue(row[props.time], "ago", theme)}</span> : null}
            </div>
            {props.body ? <p style={quiet}>{text(row[props.body])}</p> : null}
          </article>
        ))}
      </div>
    );
  },
});
