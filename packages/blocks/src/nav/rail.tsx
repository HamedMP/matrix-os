/** nav.rail: titled sections of selectable items, such as agents, worktrees and pinned chats. Bounded: 12 sections of 50 items. */
import { navRailManifest } from "../manifests/chats.js";
import { defineBlock } from "../manifest.js";
import { rowsOf } from "../format.js";
import { label, rowButton } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { text } from "../values.js";
import { statusOf } from "../agent/status.js";
import { Dot } from "../agent/marks.js";
import { ellipsis, mono } from "../work/tree.js";

export const navRail = defineBlock({
  manifest: navRailManifest,
  Component: ({ props, data, emit }) => {
    const { statusWords } = useBlockTheme();
    const current = typeof data.current === "string" ? data.current : null;
    const sections = rowsOf(data.sections, 12)
      .map((section) => ({ id: text(section.id, 80), title: text(section.title, 40), items: rowsOf(section.items, 50).map((item): Record<string, unknown> & { id: string } => ({ ...item, id: text(item.id, 80) })).filter((item) => item.id) }))
      .filter((section) => section.id);
    return (
      <nav aria-label={props.label} style={{ display: "grid", gap: "calc(var(--space) * 2)", padding: "calc(var(--space) * 1.5) 4px", borderRadius: "var(--r3)", background: "var(--s1)" }}>
        {sections.map((section) => (
          <div key={section.id} role="group" aria-label={section.title || section.id} style={{ display: "grid", gap: 2 }}>
            {section.title ? <h3 style={{ ...label, fontSize: 12, padding: "0 calc(var(--space) * 1.5)", fontWeight: 400 }}>{section.title}</h3> : null}
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 2 }}>
              {section.items.map((item) => {
                const id = item.id;
                const active = id === current;
                const status = item.status === undefined ? null : statusOf(item.status);
                const meta = status ? statusWords[status] : text(item.meta, 24);
                return (
                  <li key={id}>
                    <button
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => emit("select", { section: section.id, id })}
                      style={{ ...rowButton, fontSize: 14, background: active ? "var(--s3)" : "transparent" }}
                    >
                      {status ? <Dot status={status} /> : null}
                      <span style={{ ...ellipsis, ...(item.mono === true ? mono : {}), flex: 1 }}>{text(item.label, 60)}</span>
                      {meta ? <span style={{ ...label, ...mono, fontSize: 11, color: status === "needs-you" ? "var(--status-needs-you)" : "var(--mu)" }}>{meta}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    );
  },
});
