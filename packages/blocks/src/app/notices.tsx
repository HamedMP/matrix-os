/** toast and notification.list. Text is always rendered as text. */
import { notificationListManifest, toastManifest } from "../manifests/navigation.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label, rowButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { text } from "../values.js";

export const toast = defineBlock({
  manifest: toastManifest,
  Component: ({ props, data, emit }) => {
    const message = typeof data.message === "string" && data.message.trim() ? data.message.slice(0, 160) : props.message;
    return (
      <div role="status" style={{ ...surface, display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)", padding: "var(--space) var(--space) var(--space) calc(var(--space) * 2)" }}>
        <span aria-hidden style={{ width: 8, height: 8, flex: "none", borderRadius: 4, background: `var(--status-${props.tone})` }} />
        <span style={{ flex: 1, fontSize: 14 }}>{message}</span>
        {props.action ? (
          <button type="button" onClick={() => emit("action", {})} style={{ minHeight: 44, padding: "0 calc(var(--space) * 2)", borderRadius: "var(--r2)", border: "1px solid var(--ln2)", background: "transparent", color: "var(--tx)", font: "inherit", fontSize: 14, cursor: "pointer" }}>
            {props.action}
          </button>
        ) : null}
      </div>
    );
  },
});

function stamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = typeof value === "string" && value.length <= 64 ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? 0 : parsed;
}

export const notificationList = defineBlock({
  manifest: notificationListManifest,
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    const selectable = Boolean(node.actions?.open);
    const rows = rowsOf(data.rows, 500)
      .map((row, index) => ({ row, index, at: stamp(row.at) }))
      .sort((a, b) => b.at - a.at || a.index - b.index)
      .slice(0, props.max);
    return (
      <ul aria-label={props.label || "Notifications"} style={{ ...surface, listStyle: "none", margin: 0, display: "grid", gap: 2 }}>
        {rows.map(({ row, index }) => {
          const title = text(row.title, 120);
          const unread = row.unread === true;
          const where = [text(row.source, 24), formatValue(row.at, "ago", theme)].filter(Boolean).join(" · ");
          const content = (
            <>
              <span aria-hidden style={{ width: 6, height: 6, flex: "none", alignSelf: "start", marginTop: 8, borderRadius: 3, background: unread ? "var(--ac)" : "transparent" }} />
              <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
                <span style={{ fontSize: 14 }}>{title}</span>
                {where ? <span style={{ ...label, fontSize: 12 }}>{where}</span> : null}
              </span>
            </>
          );
          const style = { ...rowButton, alignItems: "start", padding: "calc(var(--space) * 1.25) calc(var(--space) * 1.5)" };
          return (
            <li key={rowKey(row, index)}>
              {selectable ? (
                <button type="button" aria-label={`${title || "Notification"}${unread ? ", unread" : ""}`} onClick={() => emit("open", { row })} style={style}>{content}</button>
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
