/** agent.tree, agent.children, pr.card, links.panel and handoff.card. Status words and colours are the owner's theme tokens. */
import { useState, type ReactNode } from "react";
import { agentChildrenManifest, agentTreeManifest, handoffCardManifest, linksPanelManifest, prCardManifest } from "../manifests/work.js";
import { defineBlock } from "../manifest.js";
import { statusOf } from "../agent/status.js";
import { Dot } from "../agent/marks.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label, quiet, rowButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { num, record, text, webAddress } from "../values.js";
import { ProviderMark } from "../agent/marks.js";
import { edgeFor, ellipsis, filterTree, flatten, mono, readAgentTree, type AgentNode } from "./tree.js";

export const agentTree = defineBlock({
  manifest: agentTreeManifest,
  Component: ({ node, props, data, emit }) => {
    const { statusWords } = useBlockTheme();
    const [query, setQuery] = useState("");
    const selectable = Boolean(node.actions?.agentSelect);
    const all = readAgentTree(data.agents);
    const waiting = flatten(all).filter((agent) => agent.status === "needs-you").length;
    const shown = filterTree([...all.filter((agent) => agent.pinned), ...all.filter((agent) => !agent.pinned)], query.slice(0, 60));
    const draw = (nodes: AgentNode[]): ReactNode =>
      nodes.map((agent) => {
        const content = (
          <>
            <ProviderMark provider={agent.provider} />
            <span style={{ display: "grid", flex: 1, minWidth: 0 }}>
              <span style={ellipsis}>{agent.name}</span>
              {agent.level === 1 && (agent.project || agent.computer) ? <span style={{ ...label, ...mono, ...ellipsis, fontSize: 11 }}>{[agent.project, agent.computer].filter(Boolean).join(" · ")}</span> : null}
            </span>
            {agent.level > 1 && agent.computer ? <span style={{ ...label, ...ellipsis, fontSize: 11, maxWidth: "40%" }}>{agent.computer}</span> : null}
            <span title={statusWords[agent.status]} style={{ display: "inline-flex" }}>
              <Dot status={agent.status} />
            </span>
          </>
        );
        const style = { ...rowButton, minHeight: 44, paddingInlineStart: `calc(var(--space) * ${1 + (agent.level - 1) * 2})`, fontSize: 14 };
        return (
          <li key={agent.key} role="treeitem" aria-label={agent.name} aria-level={agent.level} aria-selected={false}>
            {selectable && agent.id ? (
              <button type="button" aria-label={agent.name} onClick={() => emit("agentSelect", { id: agent.id })} style={style}>{content}</button>
            ) : (
              <div style={{ ...style, cursor: "default" }}>{content}</div>
            )}
            {agent.children.length > 0 ? <ul role="group" style={{ listStyle: "none", margin: 0, padding: 0 }}>{draw(agent.children)}</ul> : null}
          </li>
        );
      });
    return (
      <section aria-label={props.label} style={{ ...surface, padding: "var(--space)", display: "grid", gap: "var(--space)", alignContent: "start" }}>
        {props.search ? (
          <input
            type="search"
            aria-label="Search agents"
            placeholder="Search"
            value={query}
            maxLength={60}
            onChange={(event) => setQuery(event.target.value)}
            style={{ minHeight: 44, padding: "0 calc(var(--space) * 1.5)", borderRadius: "var(--r2)", border: "1px solid var(--ln)", background: "var(--s2)", color: "var(--tx)", font: "inherit", fontSize: 14 }}
          />
        ) : null}
        {waiting > 0 ? <p style={{ ...label, color: "var(--status-needs-you)", paddingInline: "calc(var(--space) * 1.5)" }}>{`${waiting} ${statusWords["needs-you"]}`}</p> : null}
        <ul role="tree" aria-label={props.label} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid" }}>
          {draw(shown)}
        </ul>
      </section>
    );
  },
});

export const agentChildren = defineBlock({
  manifest: agentChildrenManifest,
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    const selectable = Boolean(node.actions?.agentSelect);
    return (
      <ul aria-label={props.label} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "var(--space)" }}>
        {rowsOf(data.children, 24).map((row, index) => {
          const name = text(row.name, 60);
          const status = statusOf(row.status);
          const where = [text(row.provider, 24), text(row.computer, 40)].filter(Boolean).join(" · ");
          const when = formatValue(row.at, "ago", theme);
          const content = (
            <>
              <span style={{ display: "flex", alignItems: "center", gap: 8, width: "100%" }}>
                <Dot status={status} />
                <span style={{ ...ellipsis, flex: 1 }}>{name}</span>
                <span style={{ ...label, fontSize: 12, color: status === "needs-you" ? "var(--status-needs-you)" : "var(--mu)" }}>{status === "needs-you" ? theme.statusWords[status] : when || theme.statusWords[status]}</span>
              </span>
              {where ? <span style={{ ...label, ...ellipsis, fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}><ProviderMark provider={text(row.provider, 24)} size={14} />{where}</span> : null}
              {text(row.summary, 120) ? <span style={{ ...label, ...mono, ...ellipsis, fontSize: 12 }}>{text(row.summary, 120)}</span> : null}
            </>
          );
          const style = { ...surface, ...rowButton, display: "grid", gap: 4, alignItems: "start", padding: "calc(var(--space) * 1.5)", border: edgeFor(status), background: "var(--s1)", fontSize: 14 };
          return (
            <li key={rowKey(row, index)} style={{ minWidth: 0 }}>
              {selectable ? (
                <button type="button" aria-label={name || "Open agent"} data-status={status} onClick={() => emit("agentSelect", { row })} style={style}>{content}</button>
              ) : (
                <div data-status={status} style={{ ...style, cursor: "default" }}>{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    );
  },
});

export const prCard = defineBlock({
  manifest: prCardManifest,
  Component: ({ data }) => {
    const pr = record(data.pr);
    const title = text(pr.title, 160) || "Pull request";
    const number = num(pr.number);
    const address = webAddress(text(pr.url, 500));
    const added = num(pr.added);
    const removed = num(pr.removed);
    const files = num(pr.files);
    const stats = [added !== null || removed !== null ? `+${added ?? 0} −${removed ?? 0}` : "", files !== null ? `${files} ${files === 1 ? "file" : "files"}` : ""].filter(Boolean).join(" · ");
    const checks = rowsOf(pr.checks, 8).map((check, index) => ({ key: rowKey(check, index), name: text(check.name, 32), status: statusOf(check.status) })).filter((check) => check.name);
    const branches = [text(pr.from, 80), text(pr.to, 80)].filter(Boolean).join(" → ");
    return (
      <article aria-label={title} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space)" }}>
          <span style={{ ...label, fontSize: 12 }}>Pull request</span>
          <span style={{ ...label, ...mono, fontSize: 12 }}>{[text(pr.agent, 40), text(pr.commit, 16)].filter(Boolean).join(" · ")}</span>
        </div>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400 }}>
          {address ? <a href={address.href} target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>{title}</a> : title}
        </h3>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space)" }}>
          <span style={{ ...mono, fontSize: 13 }}>{[number !== null ? `#${number}` : "", branches].filter(Boolean).join(" ")}</span>
          {checks.length > 0 ? (
            <ul aria-label="Checks" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", gap: 6 }}>
              {checks.map((check) => (
                <li key={check.key} data-status={check.status} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 10px", borderRadius: 12, background: "var(--s3)", fontSize: 12 }}>
                  <Dot status={check.status} />
                  {check.name}
                </li>
              ))}
            </ul>
          ) : null}
          {stats ? <span style={{ ...label, ...mono, fontSize: 12, marginInlineStart: "auto" }}>{stats}</span> : null}
        </div>
      </article>
    );
  },
});

const LINK_SECTIONS = [
  { key: "children", title: "Children" },
  { key: "results", title: "Results on this page" },
  { key: "backlinks", title: "Backlinks" },
] as const;

export const linksPanel = defineBlock({
  manifest: linksPanelManifest,
  Component: ({ node, props, data, emit }) => {
    const selectable = Boolean(node.actions?.open);
    const sections = LINK_SECTIONS.map((section) => ({ ...section, rows: rowsOf(data[section.key], 50) })).filter((section) => section.rows.length > 0);
    return (
      <section aria-label={props.label} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 2)" }}>
        {sections.map((section) => (
          <div key={section.key} style={{ display: "grid", gap: 2 }}>
            <h3 style={{ ...label, fontSize: 12, fontWeight: 400 }}>{section.title}</h3>
            <ul aria-label={section.title} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid" }}>
              {section.rows.map((row, index) => {
                const title = text(row.title, 120);
                return (
                  <li key={rowKey(row, index)}>
                    {selectable ? (
                      <button type="button" aria-label={title || "Open"} onClick={() => emit("open", { row })} style={{ ...rowButton, paddingInline: 0, fontSize: 14 }}>{title}</button>
                    ) : (
                      <p style={{ margin: 0, minHeight: 32, display: "flex", alignItems: "center", fontSize: 14 }}>{title}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </section>
    );
  },
});

function Party({ value }: { value: unknown }) {
  const party = record(value);
  const status = statusOf(party.status);
  return (
    <li style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32, padding: "0 12px", borderRadius: 16, background: "var(--s3)", fontSize: 12, maxWidth: "100%" }}>
      <Dot status={status} />
      <span style={ellipsis}>{[text(party.name, 60), text(party.computer, 40)].filter(Boolean).join(" · ")}</span>
    </li>
  );
}

export const handoffCard = defineBlock({
  manifest: handoffCardManifest,
  Component: ({ props, data }) => {
    const handoff = record(data.handoff);
    const summary = text(handoff.summary, 300);
    return (
      <article aria-label={props.title} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400 }}>{props.title}</h3>
        <ul aria-label="From and to" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space)" }}>
          <Party value={handoff.from} />
          <Party value={handoff.to} />
        </ul>
        {summary ? <p style={quiet}>{summary}</p> : null}
      </article>
    );
  },
});
