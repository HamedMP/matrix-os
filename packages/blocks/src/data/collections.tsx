/** Row blocks: list, table and feed. Selectable rows are real buttons with 44 px targets. */
import { z } from "zod/v4";
import { defineBlock } from "../manifest.js";
import { FieldSchema, FormatSchema, formatValue, rowKey, rowsOf } from "../format.js";
import { label, quiet, rowButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";

const ROWS = { kind: "rows", of: { kind: "any" } } as const;
const RowSelect = z.object({ row: z.record(z.string(), z.unknown()) });
const MAX_ROWS = 200;

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

export const list = defineBlock({
  manifest: {
    type: "list",
    version: 1,
    category: "data",
    summary: "A list of rows with a main line, an optional second line and a detail on the right.",
    props: z.object({
      primary: FieldSchema.default("title"),
      secondary: FieldSchema.optional(),
      meta: FieldSchema.optional(),
      metaFormat: FormatSchema.optional(),
      max: z.int().min(1).max(MAX_ROWS).default(50),
      label: z.string().max(60).default(""),
    }),
    binds: { rows: ROWS },
    events: { rowSelect: RowSelect },
    size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
    use: ["tasks, chats, people or any short records", "a list the owner opens items from"],
    avoid: ["records with many columns to compare: use table"],
    examples: [{ prompt: "My open tasks", node: { id: "n_tasks", type: "list", props: { primary: "title", meta: "due", metaFormat: "date:MMM d" }, bind: { rows: "tasks" } } }],
    empty: "Nothing in this list yet",
    a11y: { role: "list", label: "List" },
  },
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    const selectable = Boolean(node.actions?.rowSelect);
    return (
      <ul role="list" aria-label={props.label || "List"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gap: 2 }}>
        {rowsOf(data.rows, props.max).map((row, index) => {
          const main = text(row[props.primary]);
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

const ColumnSchema = z.object({
  field: FieldSchema,
  label: z.string().max(40).optional(),
  format: FormatSchema.optional(),
  align: z.enum(["start", "end"]).default("start"),
});

export const table = defineBlock({
  manifest: {
    type: "table",
    version: 1,
    category: "data",
    summary: "Rows with aligned columns the owner can compare and open.",
    props: z.object({ columns: z.array(ColumnSchema).max(12).default([]), max: z.int().min(1).max(MAX_ROWS).default(100), label: z.string().max(60).default("") }),
    binds: { rows: ROWS },
    events: { rowSelect: RowSelect },
    size: { minSpan: 6, idealSpan: 12, minHeight: 4 },
    use: ["records with three or more fields to compare", "expenses, runs, files"],
    avoid: ["one or two fields per record: use list"],
    examples: [{
      prompt: "Every expense this month",
      node: { id: "n_rows", type: "table", props: { columns: [{ field: "date", format: "date:MMM d" }, { field: "merchant" }, { field: "amount", format: "currency:EUR", align: "end" }] }, bind: { rows: "spend" } },
    }],
    empty: "No rows yet",
    a11y: { role: "table", label: "Table" },
  },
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
  manifest: {
    type: "feed",
    version: 1,
    category: "data",
    summary: "A stream of recent events, newest first, each with when it happened.",
    props: z.object({ title: FieldSchema.default("title"), body: FieldSchema.optional(), time: FieldSchema.optional(), max: z.int().min(1).max(MAX_ROWS).default(30), label: z.string().max(60).default("") }),
    binds: { rows: ROWS },
    events: {},
    size: { minSpan: 3, idealSpan: 4, minHeight: 4 },
    use: ["notifications, agent activity, recent changes"],
    avoid: ["items the owner needs to compare: use table"],
    examples: [{ prompt: "What my agents did today", node: { id: "n_activity", type: "feed", props: { title: "summary", time: "at" }, bind: { rows: "events | sort:-at | limit:30" } } }],
    empty: "Nothing has happened yet",
    a11y: { role: "feed", label: "Activity" },
  },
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
