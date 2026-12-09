import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CheckCheck } from "lucide-react";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { formatAge } from "./inbox-model.js";
import { nodeAttention, treeRows, type NodeAttention } from "./nodes-model.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { isAgentMarkKind, type PillTone } from "../studio/primitives/primitive-model.js";
import { Button } from "../Button.js";
import "./space-tree.css";

const TONE: Record<NodeAttention, PillTone> = { working: "working", needs_you: "needs-you", failed: "failed", done: "done", idle: "neutral" };
const ATTENTION_TEXT: Record<NodeAttention, string> = { working: "Working", needs_you: "Needs you", failed: "Failed", done: "Done", idle: "Idle" };

function isFinished(node: AgentNode): boolean {
  return node.state === "finished" || node.state === "removed";
}

function stateText(node: AgentNode): string {
  if (isFinished(node) && node.exitCode !== null) return `Exited ${node.exitCode}`;
  return ATTENTION_TEXT[nodeAttention(node)];
}

function startedAgo(iso: string, now: number): string {
  const value = formatAge(iso, now);
  return value === "now" ? "just now" : `${value} ago`;
}

function whereText(node: AgentNode, computerName: string): string {
  return `${node.placement.replace("_", " ")} · ${computerName}`;
}

/**
 * 80.7 Space tree: parent → child across tabs, splits and computers, with each row's placement and live state in words;
 * finished children fold into an "n finished" row. The selected node shows Parent, Where, Labels, Lifetime and Started.
 */
export function SpaceTree({ nodes, computerName, now, onOpen }: { nodes: readonly AgentNode[]; computerName: string; now: number; onOpen(node: AgentNode): void }) {
  const rows = useMemo(() => treeRows(nodes), [nodes]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showFinished, setShowFinished] = useState(false);
  const finished = rows.filter((row) => row.depth > 0 && isFinished(row.node));
  const visible = showFinished ? rows : rows.filter((row) => !finished.includes(row));
  const selected = visible.find((row) => row.node.id === selectedId)?.node ?? visible[0]?.node ?? null;
  const parent = selected?.parentNodeId ? nodes.find((node) => node.id === selected.parentNodeId) : null;
  const list = useRef<HTMLUListElement>(null);
  // Tree keyboard model: one row in the Tab order (the selected one); arrows, Home and End move; Enter opens.
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const index = visible.findIndex((row) => row.node.id === selected?.id);
    const next = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : null;
    if (event.key === "Enter" && selected) {
      event.preventDefault();
      onOpen(selected);
      return;
    }
    if (next === null || next < 0 || next >= visible.length) return;
    event.preventDefault();
    const id = visible[next]!.node.id;
    setSelectedId(id);
    list.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)?.focus();
  };
  if (rows.length === 0) return <p role="status" className="sx-meta st-space-empty">Nothing spawned yet</p>;
  return (
    <div className="st-space" data-testid="space-tree">
      <div className="st-space-list">
        <ul role="tree" aria-label="Space tree" ref={list} onKeyDown={onKeyDown}>
          {visible.map(({ node, depth }) => {
            const attention = nodeAttention(node);
            return (
              <li key={node.id} role="none">
                <button type="button" role="treeitem" aria-selected={node.id === selected?.id} aria-level={depth + 1} tabIndex={node.id === selected?.id ? 0 : -1} data-node-id={node.id}
                  className="st-space-row" data-selected={node.id === selected?.id ? "" : undefined} style={{ paddingLeft: 12 + depth * 24 }}
                  onClick={() => setSelectedId(node.id)} onDoubleClick={() => onOpen(node)}>
                  {depth > 0 ? <span className="st-space-branch" aria-hidden /> : null}
                  {node.harness && isAgentMarkKind(node.harness) ? <AgentMark agent={node.harness} /> : <AgentMark agent="shell" />}
                  <span className="st-space-text">
                    <span className="st-space-name">{node.name}</span>
                    <span className="st-space-meta">{whereText(node, computerName)}</span>
                  </span>
                  <Pill tone={isFinished(node) && node.exitCode === 0 ? "done" : TONE[attention]}>{stateText(node)}</Pill>
                </button>
              </li>
            );
          })}
        </ul>
        {finished.length > 0 ? (
          <div className="st-space-finished">
            <CheckCheck aria-hidden size={14} />
            <span className="st-space-name">{finished.length} finished</span>
            <span className="st-space-meta">{finished.slice(0, 2).map((row) => `${row.node.name} ${stateText(row.node).toLowerCase()}`).join(" · ")}</span>
            <span className="sx-spacer" />
            <Button tone="studio" variant="ghost" size="sm" onClick={() => setShowFinished((value) => !value)}>{showFinished ? "Hide" : "Show"}</Button>
          </div>
        ) : null}
      </div>
      {selected ? (
        <aside className="st-space-details" aria-label={`${selected.name} details`}>
          <h3 className="st-space-title">{selected.harness && isAgentMarkKind(selected.harness) ? <AgentMark agent={selected.harness} /> : null}{selected.name}</h3>
          <Pill tone={TONE[nodeAttention(selected)]}>{stateText(selected)}</Pill>
          <dl>
            <div><dt>Parent</dt><dd>{parent?.name ?? "—"}</dd></div>
            <div><dt>Where</dt><dd>{whereText(selected, computerName)}</dd></div>
            <div><dt>Labels</dt><dd>{Object.keys(selected.labels).length ? Object.entries(selected.labels).map(([key, value]) => (value ? `${key}=${value}` : key)).join(" · ") : "—"}</dd></div>
            <div><dt>Lifetime</dt><dd>{selected.lifetime === "outlive" ? "Keeps running if the parent stops" : "Ends with the parent"}</dd></div>
            <div><dt>Started</dt><dd>{startedAgo(selected.createdAt, now)} · by {selected.createdBy === "agent" ? "an agent" : "you"}</dd></div>
          </dl>
          <div className="sx-row-actions">
            <Button tone="studio" size="sm" onClick={() => onOpen(selected)}>Focus</Button>
          </div>
        </aside>
      ) : null}
    </div>
  );
}
