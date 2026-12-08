import { useMemo, useState, type CSSProperties } from "react";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { formatAge } from "./inbox-model.js";
import { nodeAttention, treeRows } from "./nodes-model.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };
const DOT: Record<ReturnType<typeof nodeAttention>, string> = { needs_you: "#EA580C", working: "#2563EB", failed: "#DC2626", done: "#16A34A", idle: "#9CA3AF" };

/**
 * 80.7 Space tree: parent → child across tabs, splits and computers, live status;
 * the selected node shows Parent, Where, Labels, Lifetime and Started.
 */
export function SpaceTree({ nodes, computerName, now, onOpen }: { nodes: readonly AgentNode[]; computerName: string; now: number; onOpen(node: AgentNode): void }) {
  const rows = useMemo(() => treeRows(nodes), [nodes]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = rows.find((row) => row.node.id === selectedId)?.node ?? rows[0]?.node ?? null;
  const parent = selected?.parentNodeId ? nodes.find((node) => node.id === selected.parentNodeId) : null;
  if (rows.length === 0) return <p role="status" className="p-6 text-center text-xs" style={muted}>Nothing spawned yet</p>;
  return <div className="grid grid-cols-[minmax(0,1fr)_240px] gap-3" data-testid="space-tree">
    <ul role="tree" aria-label="Space tree" className="flex flex-col text-xs">
      {rows.map(({ node, depth }) => <li key={node.id} role="treeitem" aria-selected={node.id === selected?.id} aria-level={depth + 1}>
        <button type="button" className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left" onClick={() => setSelectedId(node.id)} onDoubleClick={() => onOpen(node)}
          style={{ paddingLeft: 4 + depth * 16, background: node.id === selected?.id ? "var(--bg-sunken, var(--muted))" : "transparent" }}>
          <span aria-hidden="true" className="size-2 rounded-full" style={{ background: DOT[nodeAttention(node)] }} />
          <span className="font-medium">{node.name}</span>
          <span style={muted}>{node.harness ?? "shell"} · {formatAge(node.lastProgressAt, now)}</span>
        </button>
      </li>)}
    </ul>
    {selected ? <dl className="flex flex-col gap-1 rounded-lg border p-2 text-xs" style={border} aria-label={`${selected.name} details`}>
      <div><dt style={muted}>Parent</dt><dd>{parent?.name ?? "—"}</dd></div>
      <div><dt style={muted}>Where</dt><dd>{computerName} · {selected.placement.replace("_", " ")}</dd></div>
      <div><dt style={muted}>Labels</dt><dd>{Object.keys(selected.labels).length ? Object.entries(selected.labels).map(([key, value]) => (value ? `${key}=${value}` : key)).join(", ") : "—"}</dd></div>
      <div><dt style={muted}>Lifetime</dt><dd>{selected.lifetime === "outlive" ? "Keeps running if the parent stops" : "Ends with the parent"}</dd></div>
      <div><dt style={muted}>Started</dt><dd>{formatAge(selected.createdAt, now)} ago · by {selected.createdBy === "agent" ? "an agent" : "you"}</dd></div>
      <button type="button" className="mt-1 self-start rounded-md border px-2 py-0.5" style={border} onClick={() => onOpen(selected)}>Open</button>
    </dl> : null}
  </div>;
}
