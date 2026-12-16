/** chat.header and chat.list: which chat is open, and the owner's other chats. */
import type { CSSProperties } from "react";
import { chatHeaderManifest, chatListManifest } from "../manifests/chats.js";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label, rowButton } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorFor, record, text } from "../values.js";
import { ellipsis, mono } from "../work/tree.js";

const iconButton: CSSProperties = { minWidth: 44, minHeight: 44, display: "grid", placeItems: "center", padding: 0, border: 0, background: "transparent", color: "var(--mu)", font: "inherit", fontSize: 16, cursor: "pointer" };

export const chatHeader = defineBlock({
  manifest: chatHeaderManifest,
  Component: ({ node, data, emit }) => {
    const chat = record(data.chat);
    const title = text(chat.title, 120) || "New chat";
    const agent = text(chat.agent, 60);
    const where = [agent, text(chat.branch, 60), text(chat.project, 60)].filter(Boolean).join(" · ");
    return (
      <div style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)", minHeight: 56, borderBottom: "1px solid var(--ln)" }}>
        <span aria-hidden style={{ width: 28, height: 28, flex: "none", borderRadius: 14, background: colorFor(agent || title) }} />
        <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
          <h2 style={{ ...ellipsis, margin: 0, fontSize: 16, fontWeight: 400 }}>{title}</h2>
          {where ? <span style={{ ...label, ...mono, ...ellipsis, fontSize: 12 }}>{where}</span> : null}
        </span>
        {node.actions?.link ? <button type="button" aria-label="Copy link" onClick={() => emit("link", {})} style={iconButton}>⛓</button> : null}
        {node.actions?.more ? <button type="button" aria-label="More" onClick={() => emit("more", {})} style={iconButton}>⋯</button> : null}
      </div>
    );
  },
});

export const chatList = defineBlock({
  manifest: chatListManifest,
  Component: ({ props, data, emit }) => {
    const theme = useBlockTheme();
    const current = typeof data.current === "string" ? data.current : null;
    const chats = rowsOf(data.chats, props.max);
    return (
      <ul aria-label={props.label} style={{ listStyle: "none", margin: 0, padding: 4, display: "grid", gap: 2 }}>
        {chats.map((row, index) => {
          const id = text(row.id, 80);
          const active = Boolean(id) && id === current;
          return (
            <li key={rowKey(row, index)}>
              <button
                type="button"
                aria-current={active ? "page" : undefined}
                disabled={!id}
                onClick={() => emit("chatSelect", { id })}
                style={{ ...rowButton, alignItems: "start", padding: "calc(var(--space) * 1.25) calc(var(--space) * 1.5)", background: active ? "var(--s3)" : "transparent" }}
              >
                <span style={{ display: "grid", flex: 1, minWidth: 0, gap: 2 }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span style={{ ...ellipsis, fontSize: 15 }}>{text(row.title, 120) || "Untitled"}</span>
                    {row.pinned === true ? <span role="img" aria-label="Pinned" style={{ ...label, fontSize: 11 }}>⚲</span> : null}
                  </span>
                  {row.preview ? <span style={{ ...label, ...ellipsis }}>{text(row.preview, 160)}</span> : null}
                </span>
                <span style={{ display: "grid", justifyItems: "end", gap: 6, flex: "none" }}>
                  <span style={{ ...label, ...mono, fontSize: 11 }}>{formatValue(row.at, "ago", theme)}</span>
                  {row.unread === true ? <span role="img" aria-label="Unread" style={{ width: 6, height: 6, borderRadius: 3, background: "var(--ac)" }} /> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  },
});
