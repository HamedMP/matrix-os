/**
 * run.graph, run.log, chat.command and decision.gate.
 *
 * Command approvals and decision gates are trust prompts (spec → Protected
 * core). These blocks show that one is pending and may offer a neutral Review
 * that routes the owner to the host prompt; they never draw answer buttons.
 */
import type { ReactNode } from "react";
import { chatCommandManifest, decisionGateManifest, runGraphManifest, runLogManifest } from "../manifests/work.js";
import { defineBlock } from "../manifest.js";
import { statusOf } from "../agent/status.js";
import { Dot } from "../agent/marks.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label, quiet, rowButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { record, text } from "../values.js";
import { ProviderMark } from "../agent/marks.js";
import { edgeFor, ellipsis, mono, outlineButton, readAgentTree, type AgentNode } from "./tree.js";

export const runGraph = defineBlock({
  manifest: runGraphManifest,
  Component: ({ node, props, data, emit }) => {
    const { statusWords } = useBlockTheme();
    const selectable = Boolean(node.actions?.nodeSelect);
    const draw = (nodes: AgentNode[]): ReactNode =>
      nodes.map((agent) => {
        const content = (
          <>
            <span style={{ display: "flex", alignItems: "center", gap: 6, width: "100%" }}>
              <Dot status={agent.status} />
              <ProviderMark provider={agent.provider} size={14} />
              <span style={{ ...ellipsis, flex: 1 }}>{agent.name}</span>
              <span style={{ ...label, ...mono, ...ellipsis, fontSize: 11, maxWidth: "45%" }}>{agent.computer}</span>
            </span>
            {agent.status === "needs-you" ? <span style={{ ...label, fontSize: 12, color: "var(--status-needs-you)" }}>{statusWords["needs-you"]}</span> : null}
            {agent.summary ? <span style={{ ...label, ...ellipsis, fontSize: 12 }}>{agent.summary}</span> : null}
          </>
        );
        const card = { ...rowButton, display: "grid", gap: 4, alignItems: "start", width: 220, padding: "calc(var(--space) * 1.25)", borderRadius: "var(--r2)", border: edgeFor(agent.status), background: "var(--s1)", fontSize: 14 };
        return (
          <li key={agent.key} role="treeitem" aria-label={agent.name} aria-level={agent.level} aria-selected={false} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "calc(var(--space) * 2)" }}>
            {selectable && agent.id ? (
              <button type="button" aria-label={agent.name} onClick={() => emit("nodeSelect", { id: agent.id })} style={card}>{content}</button>
            ) : (
              <div style={{ ...card, cursor: "default" }}>{content}</div>
            )}
            {agent.children.length > 0 ? (
              <ul role="group" style={{ listStyle: "none", margin: 0, padding: "calc(var(--space) * 2) 0 0", borderTop: "1px solid var(--ln2)", display: "flex", gap: "calc(var(--space) * 2)", justifyContent: "center" }}>
                {draw(agent.children)}
              </ul>
            ) : null}
          </li>
        );
      });
    return (
      <section aria-label={props.label} style={{ ...surface, overflowX: "auto", backgroundImage: "radial-gradient(var(--ln2) 1px, transparent 1px)", backgroundSize: "16px 16px" }}>
        <ul role="tree" aria-label={props.label} style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", justifyContent: "center", gap: "calc(var(--space) * 2)", minWidth: "max-content" }}>
          {draw(readAgentTree(data.run))}
        </ul>
      </section>
    );
  },
});

export const runLog = defineBlock({
  manifest: runLogManifest,
  Component: ({ node, props, data, emit }) => {
    const theme = useBlockTheme();
    return (
      <section aria-label={props.title} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space)" }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400 }}>{props.title}</h3>
          {node.actions?.pause ? (
            <button type="button" onClick={() => emit("pause", {})} style={outlineButton}>Pause all</button>
          ) : null}
        </div>
        <ol role="log" aria-label={props.title} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4, ...mono, fontSize: 12 }}>
          {rowsOf(data.entries, props.max).map((row, index) => (
            <li key={rowKey(row, index)} style={{ display: "flex", gap: "calc(var(--space) * 1.5)" }}>
              <span style={{ color: "var(--mu)", flex: "none" }}>{formatValue(row.at, "date:HH:mm", theme)}</span>
              <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{text(row.text, 300)}</span>
            </li>
          ))}
        </ol>
      </section>
    );
  },
});

/** A neutral way to reach the host prompt; never worded as an answer. */
function ReviewButton({ id, emit }: { id: string; emit: (event: string, payload: unknown) => void }) {
  return (
    <button type="button" onClick={() => emit("review", { id })} style={outlineButton}>Review</button>
  );
}

export const chatCommand = defineBlock({
  manifest: chatCommandManifest,
  Component: ({ node, data, emit }) => {
    const { statusWords } = useBlockTheme();
    const command = record(data.command);
    const id = text(command.id, 80);
    const status = statusOf(command.status ?? "needs-you");
    const title = `${text(command.agent, 60) || "An agent"} wants to run a command`;
    const where = [text(command.project, 60), text(command.computer, 40)].filter(Boolean).join(" · ");
    return (
      <article aria-label={title} style={{ ...surface, border: edgeFor(status), display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space)" }}>
          <ProviderMark provider={text(command.provider, 24)} />
          <h3 style={{ margin: 0, flex: 1, fontSize: 15, fontWeight: 400 }}>{title}</h3>
          <span style={{ ...label, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 10px", borderRadius: 12, background: "var(--s3)" }}>
            <Dot status={status} />
            {statusWords[status]}
          </span>
        </div>
        <pre style={{ margin: 0, padding: "calc(var(--space) * 1.5)", borderRadius: "var(--r2)", background: "var(--s2)", overflowX: "auto", fontSize: 13 }}>
          <code style={mono}>{text(command.command, 1000)}</code>
        </pre>
        {where || (node.actions?.review && id) ? (
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space)" }}>
            {node.actions?.review && id ? <ReviewButton id={id} emit={emit} /> : null}
            <span style={{ ...label, ...mono, fontSize: 12, marginInlineStart: "auto" }}>{where}</span>
          </div>
        ) : null}
      </article>
    );
  },
});

export const decisionGate = defineBlock({
  manifest: decisionGateManifest,
  Component: ({ node, data, emit }) => {
    const gate = record(data.gate);
    const id = text(gate.id, 80);
    const status = statusOf(gate.status ?? "needs-you");
    const title = ["Decision", text(gate.title, 80)].filter(Boolean).join(" · ");
    const summary = text(gate.summary, 200);
    const options = rowsOf(gate.options, 6);
    return (
      <article aria-label={title} style={{ ...surface, border: edgeFor(status), display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <div style={{ display: "grid", gap: 4 }}>
          <h3 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8, fontSize: 15, fontWeight: 400 }}>
            <Dot status={status} />
            {title}
          </h3>
          {summary ? <p style={quiet}>{summary}</p> : null}
        </div>
        <ol aria-label="Options" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--space)" }}>
          {options.map((option, index) => (
            <li key={rowKey(option, index)} style={{ display: "flex", alignItems: "center", gap: "var(--space)", minHeight: 44, padding: "0 calc(var(--space) * 1.5)", borderRadius: "var(--r2)", border: "1px solid var(--ln)" }}>
              <span style={{ ...label, ...mono, fontSize: 12 }}>{String.fromCharCode(65 + index)}</span>
              <span style={{ flex: 1, minWidth: 0, fontSize: 14 }}>{text(option.label, 120)}</span>
              <span style={{ ...label, ...mono, fontSize: 12 }}>{text(option.by, 60)}</span>
            </li>
          ))}
        </ol>
        {node.actions?.review && id ? (
          <div>
            <ReviewButton id={id} emit={emit} />
          </div>
        ) : null}
      </article>
    );
  },
});
