/**
 * What happens inside a chat turn: chat.tool, chat.thinking, chat.approval,
 * chat.ask and chat.artifact. Agent text and tool output are data, so they are
 * always rendered as text. chat.approval is a trust prompt (spec → Protected
 * core): it shows that an approval is pending and offers only a neutral Review
 * that routes the owner to the host prompt; it never draws an answer.
 */
import { useId, useState } from "react";
import { chatApprovalManifest, chatArtifactManifest, chatAskManifest, chatThinkingManifest, chatToolManifest } from "../manifests/chats.js";
import { defineBlock } from "../manifest.js";
import { rowKey, rowsOf } from "../format.js";
import { label, quiet, rowButton, solidButton, surface } from "../styles.js";
import { useBlockTheme } from "../theme.js";
import { colorFor, initial, record, text } from "../values.js";
import { statusOf } from "../agent/status.js";
import { Dot } from "../agent/marks.js";
import { AppIcon } from "../app/AppIcon.js";
import { SLUG } from "../manifests/app.js";
import { ReviewButton } from "../work/ReviewButton.js";
import { edgeFor, ellipsis, mono, outlineButton } from "../work/tree.js";
import { useStartingAt } from "../hooks.js";

const MAX_OUTPUT = 8000;

const KIND_MARKS: Record<string, string> = { edit: "▤", test: "✓", command: "›", read: "◔", search: "⌕" };

export const chatTool = defineBlock({
  manifest: chatToolManifest,
  Component: ({ node, props, data, emit }) => {
    const [opened, setOpened] = useState<Record<string, boolean>>({});
    const selectable = Boolean(node.actions?.stepSelect);
    const steps = rowsOf(data.steps, props.max);
    return (
      <ul aria-label="Steps" style={{ ...surface, listStyle: "none", margin: 0, padding: 4, display: "grid" }}>
        {steps.map((row, index) => {
          const key = rowKey(row, index);
          const id = text(row.id, 80);
          const output = text(row.output, MAX_OUTPUT);
          const open = opened[key] === true;
          const status = statusOf(row.status);
          const line = (
            <>
              <span aria-hidden style={{ width: 16, flex: "none", textAlign: "center", color: status === "failed" ? "var(--status-failed)" : "var(--mu)" }}>{KIND_MARKS[text(row.kind, 16)] ?? "•"}</span>
              <span style={{ ...ellipsis, flex: 1 }}>{text(row.title, 120)}</span>
              {row.meta ? <span style={{ ...label, ...mono, fontSize: 12 }}>{text(row.meta, 40)}</span> : null}
              {status === "working" || status === "failed" ? <Dot status={status} /> : null}
            </>
          );
          const divider = index > 0 ? { borderTop: "1px solid var(--ln)" } : {};
          return (
            <li key={key} style={{ ...divider, fontSize: 14 }}>
              {output ? (
                <button type="button" aria-expanded={open} onClick={() => setOpened({ ...opened, [key]: !open })} style={rowButton}>
                  {line}
                  <span aria-hidden style={{ color: "var(--mu)" }}>{open ? "▾" : "▸"}</span>
                </button>
              ) : selectable && id ? (
                <button type="button" onClick={() => emit("stepSelect", { id })} style={rowButton}>{line}</button>
              ) : (
                <div style={{ ...rowButton, cursor: "default" }}>{line}</div>
              )}
              {output && open ? (
                <pre style={{ margin: "0 calc(var(--space) * 1.5) var(--space)", padding: "calc(var(--space) * 1.5)", borderRadius: "var(--r2)", background: "var(--s2)", overflowX: "auto", fontSize: 12, whiteSpace: "pre-wrap" }}>
                  <code style={mono}>{output}</code>
                </pre>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  },
});

export const chatThinking = defineBlock({
  manifest: chatThinkingManifest,
  Component: ({ data }) => (
    <p role="status" aria-live="polite" style={{ ...quiet, display: "flex", alignItems: "center", gap: "var(--space)" }}>
      <span aria-hidden style={{ width: 18, height: 18, flex: "none", borderRadius: 9, background: "var(--ac)", boxShadow: "0 0 0 3px var(--s3)" }} />
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{text(data.text, 300)}</span>
    </p>
  ),
});

export const chatApproval = defineBlock({
  manifest: chatApprovalManifest,
  Component: ({ node, data, emit }) => {
    const { statusWords } = useBlockTheme();
    const approval = record(data.approval);
    const id = text(approval.id, 80);
    const status = statusOf(approval.status ?? "needs-you");
    const title = text(approval.title, 120) || "An agent is waiting for you";
    const summary = text(approval.summary, 200);
    const agent = text(approval.agent, 60);
    return (
      <article aria-label={title} style={{ ...surface, border: edgeFor(status), display: "grid", gap: "var(--space)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space)" }}>
          <span style={{ ...label, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 10px", borderRadius: 12, background: "var(--s3)" }}>
            <Dot status={status} />
            {statusWords[status]}
          </span>
          {agent ? <span style={{ ...label, ...mono, fontSize: 12 }}>{agent}</span> : null}
        </div>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 400, overflowWrap: "anywhere" }}>{title}</h3>
        {summary ? <p style={{ ...quiet, fontSize: 13 }}>{summary}</p> : null}
        {node.actions?.review && id ? (
          <div>
            <ReviewButton id={id} emit={emit} />
          </div>
        ) : null}
      </article>
    );
  },
});

export const chatAsk = defineBlock({
  manifest: chatAskManifest,
  Component: ({ data, emit }) => {
    const name = useId();
    const ask = record(data.ask);
    const id = text(ask.id, 80);
    const question = text(ask.question, 200) || "Question";
    const options = rowsOf(ask.options, 6).map((option) => ({ id: text(option.id, 80), label: text(option.label, 120), recommended: option.recommended === true })).filter((option) => option.id && option.label);
    const [chosen, setChosen] = useStartingAt(id, "");
    return (
      <div role="radiogroup" aria-label={question} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        <p style={{ margin: 0, fontSize: 16 }}>{question}</p>
        {options.map((option) => (
          <label key={option.id} style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)", minHeight: 44, padding: "0 calc(var(--space) * 1.5)", borderRadius: "var(--r2)", border: chosen === option.id ? "1px solid var(--tx)" : "1px solid var(--ln2)", cursor: "pointer", fontSize: 14 }}>
            <input
              type="radio"
              name={name}
              value={option.id}
              checked={chosen === option.id}
              onChange={() => {
                setChosen(option.id);
                emit("answer", { id, option: option.id });
              }}
              style={{ margin: 0, accentColor: "var(--tx)" }}
            />
            <span style={{ flex: 1, minWidth: 0 }}>{option.label}</span>
            {option.recommended ? <span style={{ ...label, ...mono, fontSize: 11 }}>recommended</span> : null}
          </label>
        ))}
      </div>
    );
  },
});

export const chatArtifact = defineBlock({
  manifest: chatArtifactManifest,
  Component: ({ node, data, emit }) => {
    const artifact = record(data.artifact);
    const name = text(artifact.name, 60) || "Untitled";
    const kind = text(artifact.kind, 24);
    const slug = text(artifact.slug, 80);
    const payload = { id: text(artifact.id, 80), slug };
    const meta = [kind, text(artifact.summary, 120)].filter(Boolean).join(" · ");
    const actions = [
      { event: "open", label: "Open", style: solidButton },
      { event: "pin", label: "Put on home", style: outlineButton },
      { event: "undo", label: "Undo", style: { ...outlineButton, border: 0, color: "var(--mu)" } },
    ].filter((action) => node.actions?.[action.event]);
    return (
      <article aria-label={name} style={{ ...surface, display: "grid", gap: "calc(var(--space) * 1.5)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "calc(var(--space) * 1.5)" }}>
          {SLUG.test(slug) && kind === "app" ? (
            <AppIcon slug={slug} name={name} size={48} />
          ) : (
            <span aria-hidden style={{ width: 48, height: 48, flex: "none", borderRadius: "var(--r2)", background: colorFor(name), color: "var(--bg)", display: "grid", placeItems: "center", fontSize: 20 }}>{initial(name)}</span>
          )}
          <span style={{ display: "grid", minWidth: 0 }}>
            <span style={{ fontSize: 16 }}>{name}</span>
            {meta ? <span style={{ ...label, ...ellipsis }}>{meta}</span> : null}
          </span>
        </div>
        {actions.length > 0 ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space)" }}>
            {actions.map((action) => (
              <button key={action.event} type="button" onClick={() => emit(action.event, payload)} style={action.style}>{action.label}</button>
            ))}
          </div>
        ) : null}
      </article>
    );
  },
});
