/** progress, list.rich, note and avatar.stack. Figures and names come from bindings only. */
import { listRichManifest, noteManifest, progressManifest, avatarStackManifest } from "../manifests/records.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label, quiet, rowButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorAt, colorFor, initial, num, text } from "../values.js";

export const progress = defineBlock({
  manifest: progressManifest,
  Component: ({ props, data }) => {
    const theme = useBlockTheme();
    const bars = rowsOf(data.rows, 200)
      .map((row) => ({ row, value: num(row[props.value]), max: num(row[props.max]) }))
      .filter((bar): bar is { row: Record<string, unknown>; value: number; max: number } => bar.value !== null && bar.max !== null && bar.max > 0)
      .slice(0, props.limit);
    return (
      <div role="group" aria-label={props.title || "Progress"} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.75)" }}>
        {props.title ? <p style={label}>{props.title}</p> : null}
        {bars.map((bar, index) => {
          const name = text(bar.row[props.label], 60);
          const ratio = bar.value / bar.max;
          const shown = Math.round(Math.min(Math.max(ratio, 0), 1) * 100);
          return (
            <div key={rowKey(bar.row, index)} style={{ display: "grid", gap: 6 }}>
              <span style={{ display: "flex", justifyContent: "space-between", gap: "var(--space)", fontSize: 14 }}>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                <span style={{ ...label, fontSize: 12, fontVariantNumeric: "tabular-nums" }}>{props.format ? formatValue(bar.value, props.format, theme) : formatValue(ratio, "percent", theme)}</span>
              </span>
              <span role="progressbar" aria-label={name || "Progress"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={shown} style={{ display: "block", height: 4, borderRadius: 2, background: "var(--s3)" }}>
                <span style={{ display: "block", height: 4, borderRadius: 2, width: `${shown}%`, background: colorAt(index) }} />
              </span>
            </div>
          );
        })}
      </div>
    );
  },
});

function Avatar({ name, size }: { name: string; size: number }) {
  return (
    <span aria-hidden style={{ width: size, height: size, flex: "none", borderRadius: size / 2, background: colorFor(name), color: "var(--bg)", display: "grid", placeItems: "center", fontSize: size * 0.4, boxShadow: "0 0 0 2px var(--s1)" }}>
      {initial(name)}
    </span>
  );
}

export const listRich = defineBlock({
  manifest: listRichManifest,
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    const selectable = Boolean(node.actions?.rowSelect);
    return (
      <ul role="list" aria-label={props.label || "List"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gap: 2 }}>
        {rowsOf(data.rows, props.max).map((row, index) => {
          const main = text(row[props.primary], 80);
          const content = (
            <>
              <Avatar name={text(row[props.avatar ?? props.primary], 80) || main} size={32} />
              <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{main}</span>
                {props.secondary ? <span style={{ ...label, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text(row[props.secondary])}</span> : null}
              </span>
              {props.meta ? <span style={{ ...label, fontSize: 12 }}>{formatValue(row[props.meta], props.metaFormat, theme)}</span> : null}
            </>
          );
          const style = { ...rowButton, minHeight: 56 };
          return (
            <li key={rowKey(row, index)}>
              {selectable ? (
                <button type="button" aria-label={main || "Open item"} style={style} onClick={() => emit("rowSelect", { row })}>{content}</button>
              ) : (
                <div style={{ ...style, cursor: "default" }}>{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    );
  },
});

const MENTION = /(@[\p{L}\p{N}_-]{1,40})/u;

export const note = defineBlock({
  manifest: noteManifest,
  Component: ({ props, data }) => {
    const words = typeof data.text === "string" ? data.text.slice(0, 4000) : "";
    const tags = Array.isArray(data.tags) ? [...new Set(data.tags.filter((tag): tag is string => typeof tag === "string").map((tag) => tag.slice(0, 40)))].slice(0, 12) : [];
    let offset = 0;
    const pieces = words.split(MENTION).map((piece) => {
      const key = `p-${offset}`;
      offset += piece.length;
      return MENTION.test(piece) ? <span key={key} style={{ color: "var(--ac)" }}>{piece}</span> : <span key={key}>{piece}</span>;
    });
    return (
      <aside role="note" aria-label={props.label || "Note"} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        {props.label ? <p style={label}>{props.label}</p> : null}
        <p style={{ margin: 0, fontSize: 18, lineHeight: 1.45, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{pieces}</p>
        {tags.length > 0 ? (
          <ul aria-label="Tags" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: 6 }}>
            {tags.map((tag) => (
              <li key={tag} style={{ ...quiet, fontSize: 12, padding: "2px 10px", borderRadius: 12, background: "var(--s3)" }}>{tag}</li>
            ))}
          </ul>
        ) : null}
      </aside>
    );
  },
});

export const avatarStack = defineBlock({
  manifest: avatarStackManifest,
  Component: ({ props, data }) => {
    const people = rowsOf(data.people, 1000).map((row) => text(row[props.name], 60)).filter(Boolean);
    const shown = people.slice(0, props.max);
    const more = people.length - shown.length;
    const names = `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
    return (
      <div role="group" aria-label={props.label ? `${props.label}: ${names}` : names} style={{ display: "flex", alignItems: "center", gap: "var(--space)" }}>
        <span aria-hidden style={{ display: "flex" }}>
          {shown.map((name, index) => (
            <span key={`${name}-${index + 1}`} style={{ marginInlineStart: index === 0 ? 0 : -8 }}>
              <Avatar name={name} size={28} />
            </span>
          ))}
          {more > 0 ? (
            <span style={{ marginInlineStart: -8, width: 28, height: 28, borderRadius: 14, background: "var(--s3)", color: "var(--mu)", display: "grid", placeItems: "center", fontSize: 11, boxShadow: "0 0 0 2px var(--s1)" }}>{`+${more}`}</span>
          ) : null}
        </span>
        {props.label ? <span style={{ ...quiet, fontSize: 13 }}>{props.label}</span> : null}
      </div>
    );
  },
});
