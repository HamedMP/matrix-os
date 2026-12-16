/** board and gallery: cards in columns, and picture tiles. */
import { useState } from "react";
import { boardManifest, galleryManifest } from "../manifests/records.js";
import { StatusSchema } from "../manifests/data.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label, quiet, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorAt, colorFor, initial, text } from "../values.js";

const MAX_DERIVED_COLUMNS = 6;

function columnsFor(rows: Record<string, unknown>[], field: string, named: Array<{ value: string; label: string }>): Array<{ value: string; label: string }> {
  if (named.length > 0) return named;
  const seen = new Set<string>();
  for (const row of rows) {
    const value = text(row[field], 40);
    if (value) seen.add(value);
    if (seen.size >= MAX_DERIVED_COLUMNS) break;
  }
  return [...seen].map((value) => ({ value, label: value }));
}

export const board = defineBlock({
  manifest: boardManifest,
  Component: ({ node, props, data, emit }) => {
    const rows = rowsOf(data.rows, 500);
    const columns = columnsFor(rows, props.column, props.columns);
    const selectable = Boolean(node.actions?.cardSelect);
    return (
      <section aria-label={props.label || "Board"} style={{ ...surface, display: "grid", gridAutoFlow: "column", gridAutoColumns: "minmax(160px, 1fr)", gap: "calc(var(--space) * 1.5)", overflowX: "auto" }}>
        {columns.map((column, columnIndex) => {
          const cards = rows.filter((row) => text(row[props.column], 40) === column.value);
          const status = StatusSchema.safeParse(column.value);
          const headingId = `${node.id}-column-${columnIndex + 1}`;
          return (
            <div key={column.value} style={{ display: "grid", gap: "var(--space)", alignContent: "start", minWidth: 0 }}>
              <h3 id={headingId} style={{ ...label, display: "flex", alignItems: "center", gap: 6, fontWeight: 400 }}>
                <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: status.success ? `var(--status-${status.data})` : colorAt(columnIndex) }} />
                <span style={{ flex: 1 }}>{column.label}</span>
                <span style={{ fontVariantNumeric: "tabular-nums" }}>{cards.length}</span>
              </h3>
              <ul aria-labelledby={headingId} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--space)" }}>
                {cards.slice(0, props.max).map((row, index) => {
                  const title = text(row[props.title], 80);
                  const content = (
                    <>
                      <span>{title}</span>
                      {props.subtitle ? <span style={{ ...label, fontSize: 12 }}>{text(row[props.subtitle], 60)}</span> : null}
                    </>
                  );
                  const style = { display: "grid", gap: 2, width: "100%", minHeight: 44, padding: "calc(var(--space) * 1.25)", borderRadius: "var(--r2)", border: "1px solid var(--ln)", background: "var(--s2)", color: "var(--tx)", font: "inherit", fontSize: 14, textAlign: "start" as const, boxSizing: "border-box" as const };
                  return (
                    <li key={rowKey(row, index)}>
                      {selectable ? (
                        <button type="button" aria-label={title || "Open card"} style={{ ...style, cursor: "pointer" }} onClick={() => emit("cardSelect", { row })}>{content}</button>
                      ) : (
                        <div style={style}>{content}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </section>
    );
  },
});

/** Same-origin paths only (for example `/files/...`), so a bound URL can never reach another host. */
const SAME_ORIGIN_PATH = /^\/(?![/\\])[A-Za-z0-9._~\-/%]{1,400}$/;

function Tile({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (SAME_ORIGIN_PATH.test(src) && failed !== src) {
    return <img src={src} alt={name} loading="lazy" onError={() => setFailed(src)} style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: "var(--r2)", display: "block" }} />;
  }
  return (
    <span aria-hidden style={{ display: "grid", placeItems: "center", width: "100%", aspectRatio: "1", borderRadius: "var(--r2)", background: colorFor(name), color: "var(--bg)", fontSize: 24 }}>
      {initial(name)}
    </span>
  );
}

export const gallery = defineBlock({
  manifest: galleryManifest,
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    const selectable = Boolean(node.actions?.itemSelect);
    return (
      <ul aria-label={props.label || "Gallery"} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: "calc(var(--space) * 2)" }}>
        {rowsOf(data.rows, props.max).map((row, index) => {
          const name = text(row[props.title], 80);
          const content = (
            <>
              <Tile src={text(row[props.image], 400)} name={name} />
              <span style={{ display: "grid", gap: 2, paddingTop: "var(--space)" }}>
                <span>{name}</span>
                {props.caption ? <span style={{ ...quiet, fontSize: 12 }}>{formatValue(row[props.caption], props.captionFormat, theme)}</span> : null}
              </span>
            </>
          );
          return (
            <li key={rowKey(row, index)}>
              {selectable ? (
                <button type="button" aria-label={name || "Open item"} onClick={() => emit("itemSelect", { row })} style={{ display: "block", width: "100%", minHeight: 44, padding: 0, background: "transparent", border: 0, color: "var(--tx)", font: "inherit", textAlign: "start", cursor: "pointer" }}>{content}</button>
              ) : (
                <div>{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    );
  },
});
