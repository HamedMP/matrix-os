import { useMemo, useState, type CSSProperties } from "react";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsInboxStore } from "./inbox-store.js";
import { formatAge } from "./inbox-model.js";
import { nodeAttention, nodeGroups } from "./nodes-model.js";
import { ChildCardStrip } from "./ChildCardStrip.js";
import { SharedNotes } from "./SharedNotes.js";
import { useAgentsInbox, useNow } from "./use-agents-inbox.js";
import { AgentSessionMenu } from "./AgentSessionMenu.js";
import { SpaceTree } from "./SpaceTree.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };
const LAST_LINE: Record<ReturnType<typeof nodeAttention>, string> = { needs_you: "?", working: "✻", failed: "✗", done: "✓", idle: "·" };

/**
 * 3c.1 Running: every spawned agent on this computer, parents with their child
 * strips (80.3), needs-you first. Empty: L6.1 "Nothing running" + New agent.
 */
export function RunningTab({ store, onOpenNode, onNewAgent }: {
  store: AgentsInboxStore;
  onOpenNode(node: AgentNode, computerId: string): void;
  onNewAgent?: () => void;
}) {
  const computers = useAgentsInbox(store);
  const now = useNow(15_000);
  const [notesFor, setNotesFor] = useState<string | null>(null);
  const [view, setView] = useState<"cards" | "tree">("cards");
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  const groups = useMemo(() => computers.flatMap((computer) => nodeGroups(Object.values(computer.nodes))
    .map((group) => ({ ...group, computer }))), [computers]);

  if (groups.length === 0) {
    return <div role="status" className="flex flex-col items-center gap-2 p-10 text-center text-xs" data-testid="running-empty">
      <p className="text-sm font-medium">Nothing running</p>
      <p style={muted}>Agents you or your agents spawn show here with their children.</p>
      {onNewAgent ? <button type="button" className="rounded-md border px-2.5 py-1" style={border} onClick={onNewAgent}>New agent</button> : null}
    </div>;
  }
  const toolbar = <div className="flex items-center gap-2 px-3 pt-3 text-xs">
    {(["cards", "tree"] as const).map((entry) => <button key={entry} type="button" aria-pressed={view === entry} onClick={() => setView(entry)}
      className="rounded-md border px-2 py-0.5" style={{ ...border, ...(view === entry ? { background: "var(--bg-sunken, var(--muted))" } : {}) }}>{entry === "cards" ? "Cards" : "Space tree"}</button>)}
    {notice ? <p role="status" className="ml-auto" style={muted}>{notice.text}{notice.undo ? <> · <button type="button" className="underline" onClick={notice.undo}>Undo</button></> : null}</p> : null}
  </div>;
  if (view === "tree") {
    return <div>{toolbar}<div className="p-3">{computers.map((computer) => <SpaceTree key={computer.computerId} nodes={Object.values(computer.nodes)} computerName={computer.name} now={now}
      onOpen={(node) => onOpenNode(node, computer.computerId)} />)}</div></div>;
  }
  return <div>{toolbar}<ul className="flex flex-col gap-2 p-3" aria-label="Running agents">
    {groups.map(({ root, children, computer }) => {
      const attention = nodeAttention(root);
      const client = store.clientFor(computer.computerId);
      return <li key={root.id} className="flex flex-col gap-2 rounded-xl border p-3" style={border} data-testid="running-group">
        <div className="flex items-center gap-2 text-xs">
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onOpenNode(root, computer.computerId)}>
            <span className="font-medium">{root.name}</span>
            <span style={muted}> · {[root.harness, computer.name].filter(Boolean).join(" · ")} · {formatAge(root.createdAt, now)}</span>
            <span className="block truncate" style={muted}>{LAST_LINE[attention]} {root.statusMessage ?? attention.replace("_", " ")}</span>
          </button>
          {client ? <button type="button" className="text-[11px] underline" style={muted} onClick={() => setNotesFor(notesFor === root.id ? null : root.id)}>Notes</button> : null}
          {client ? <AgentSessionMenu node={root} client={client} onNotice={setNotice} onOpen={(node) => onOpenNode(node, computer.computerId)} /> : null}
        </div>
        {client ? <ChildCardStrip childNodes={children} now={now} computerName={computer.name}
          onOpen={(child) => onOpenNode(child, computer.computerId)}
          onSend={(child, text) => client.nodes.send(child.id, text)} /> : null}
        {client && notesFor === root.id ? <SharedNotes client={client} nodeId={root.id} /> : null}
      </li>;
    })}
  </ul></div>;
}
