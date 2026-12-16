/** computer.list, computer.tabs, page.tabs and status.bar. Counts come from bound rows, never from props. */
import type { CSSProperties } from "react";
import { computerListManifest, computerTabsManifest, PAGE_TABS, pageTabsManifest, statusBarManifest } from "../manifests/work.js";
import { defineBlock } from "../manifest.js";
import { statusOf } from "../agent/status.js";
import { Dot } from "../agent/marks.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { moveWithKeys, useChoice, type Option } from "../nav/nav.js";
import { label, rowButton, solidButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { num, text } from "../values.js";
import { ellipsis, mono } from "./tree.js";

function onlineCounts(rows: Record<string, unknown>[]): string {
  const online = rows.filter((row) => row.online === true).length;
  return `${online} online · ${rows.length - online} unavailable`;
}

const tab: CSSProperties = { minHeight: 44, padding: "0 calc(var(--space) * 1.75)", background: "transparent", border: 0, font: "inherit", fontSize: 14, cursor: "pointer", whiteSpace: "nowrap" };

function ScreenIcon() {
  return <span aria-hidden style={{ width: 14, height: 11, flex: "none", border: "1.5px solid currentColor", borderRadius: 3, boxSizing: "border-box" }} />;
}

export const computerList = defineBlock({
  manifest: computerListManifest,
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    const selectable = Boolean(node.actions?.computerSelect);
    const rows = rowsOf(data.computers, 50);
    return (
      <section aria-label={props.title} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "var(--space)" }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400 }}>{props.title}</h3>
          <span style={{ ...label, ...mono, fontSize: 12 }}>{onlineCounts(rows)}</span>
        </div>
        <ul aria-label={props.title} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid" }}>
          {rows.map((row, index) => {
            const name = text(row.name, 60);
            const online = row.online === true;
            const agents = num(row.agents);
            const lastSeen = formatValue(row.lastSeen, "ago", theme);
            const detail = [text(row.summary, 40), online ? (agents ? `${agents} ${agents === 1 ? "agent" : "agents"}` : "idle") : lastSeen ? `last seen ${lastSeen}` : ""].filter(Boolean).join(" · ");
            const content = (
              <>
                <span aria-hidden style={{ width: 36, height: 36, flex: "none", borderRadius: "var(--r2)", background: "var(--s2)", color: "var(--mu)", display: "grid", placeItems: "center" }}><ScreenIcon /></span>
                <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
                  <span style={ellipsis}>{name}</span>
                  {detail ? <span style={{ ...label, ...ellipsis, fontSize: 12 }}>{detail}</span> : null}
                </span>
                <span style={{ ...label, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 10px", borderRadius: 12, background: "var(--s3)" }}>
                  <Dot status={online ? "done" : "idle"} />
                  {online ? "online" : "unavailable"}
                </span>
              </>
            );
            const style = { ...rowButton, minHeight: 60, paddingInline: 0, borderRadius: 0, borderBottom: index < rows.length - 1 ? "1px solid var(--ln)" : 0, fontSize: 15 };
            return (
              <li key={rowKey(row, index)}>
                {selectable ? (
                  <button type="button" aria-label={name || "Open computer"} onClick={() => emit("computerSelect", { row })} style={style}>{content}</button>
                ) : (
                  <div style={{ ...style, cursor: "default" }}>{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    );
  },
});

export const computerTabs = defineBlock({
  manifest: computerTabsManifest,
  Component: ({ node, props, data, emit }) => {
    const options: Option[] = rowsOf(data.computers, 16)
      .map((row) => ({ value: text(row.id, 80), label: text(row.name, 40) }))
      .filter((option) => option.value && option.label);
    const current = typeof data.current === "string" ? data.current : undefined;
    const [value, choose] = useChoice(options, current, (_event, payload) => emit("change", { id: (payload as { value: string }).value }));
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 4, overflowX: "auto" }}>
        <div role="tablist" aria-label={props.label} style={{ display: "flex", gap: 4 }}>
          {options.map((option, index) => {
            const active = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => choose(option.value)}
                onKeyDown={(event) => moveWithKeys(event, options, index, choose)}
                style={{ ...tab, display: "inline-flex", alignItems: "center", gap: 8, borderRadius: "var(--r2)", border: active ? "1px solid var(--ln2)" : "1px solid transparent", background: active ? "var(--s1)" : "transparent", color: active ? "var(--tx)" : "var(--mu)" }}
              >
                <ScreenIcon />
                {option.label}
              </button>
            );
          })}
        </div>
        {node.actions?.add ? (
          <button type="button" aria-label="Add a computer" onClick={() => emit("add", {})} style={{ ...tab, minWidth: 44, padding: 0, color: "var(--mu)", fontSize: 20 }}>+</button>
        ) : null}
      </div>
    );
  },
});

const PAGE_TAB_LABELS: Record<(typeof PAGE_TABS)[number], string> = { page: "Page", terminal: "Terminal", files: "Files", changes: "Changes" };

export const pageTabs = defineBlock({
  manifest: pageTabsManifest,
  Component: ({ props, data, emit }) => {
    const options: Option[] = props.tabs.map((value) => ({ value, label: PAGE_TAB_LABELS[value] }));
    const [value, choose] = useChoice(options, props.selected, emit);
    const trail = Array.isArray(data.trail) ? data.trail.slice(0, 6).map((step) => text(step, 60)).filter(Boolean) : [];
    return (
      <div style={{ display: "grid", gap: "var(--space)" }}>
        {trail.length > 0 ? (
          <nav aria-label="Where this is">
            <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 13, color: "var(--mu)" }}>
              {trail.map((step, index) => (
                <li key={`${index}-${step}`} aria-current={index === trail.length - 1 ? "page" : undefined} style={{ display: "inline-flex", gap: 6, color: index === trail.length - 1 ? "var(--tx)" : "var(--mu)" }}>
                  {index > 0 ? <span aria-hidden>/</span> : null}
                  {step}
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <div role="tablist" aria-label={props.label} style={{ display: "flex", gap: 2, overflowX: "auto" }}>
          {options.map((option, index) => {
            const active = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => choose(option.value)}
                onKeyDown={(event) => moveWithKeys(event, options, index, choose)}
                style={{ ...tab, borderRadius: "var(--r2)", background: active ? "var(--s1)" : "transparent", color: active ? "var(--tx)" : "var(--mu)" }}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
    );
  },
});

export const statusBar = defineBlock({
  manifest: statusBarManifest,
  Component: ({ node, data, emit }) => {
    const { statusWords } = useBlockTheme();
    const computers = rowsOf(data.computers, 200);
    const agents = rowsOf(data.agents, 1000).map((row) => statusOf(row.status));
    const running = agents.filter((status) => status === "working").length;
    const waiting = agents.filter((status) => status === "needs-you").length;
    const branch = text(data.branch, 80);
    const item: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" };
    return (
      <footer style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 2)", minHeight: 44, padding: "0 calc(var(--space) * 2)", borderRadius: "var(--r2)", border: "1px solid var(--ln)", background: "var(--s1)", color: "var(--mu)", fontSize: 12, overflowX: "auto" }}>
        {computers.length > 0 ? <span style={item}><Dot status="done" />{onlineCounts(computers)}</span> : null}
        {branch ? <span style={{ ...item, ...mono }}>{branch}</span> : null}
        <span style={{ flex: 1 }} />
        {running > 0 ? <span style={item}><Dot status="working" />{`${running} ${statusWords.working}`}</span> : null}
        {waiting > 0 ? <span style={{ ...item, color: "var(--status-needs-you)" }}><Dot status="needs-you" />{`${waiting} ${statusWords["needs-you"]}`}</span> : null}
        {node.actions?.shortcuts ? (
          <button type="button" onClick={() => emit("shortcuts", {})} style={{ ...tab, padding: "0 var(--space)", color: "var(--mu)", fontSize: 12 }}>Shortcuts</button>
        ) : null}
      </footer>
    );
  },
});
