import { useMemo, useState } from "react";
import { Network } from "lucide-react";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsInboxStore } from "./inbox-store.js";
import type { RunningGrouping } from "./RunningControls.js";
import { useRunningProjects } from "./running-projects.js";
import { runningSections, ATTENTION_LABEL } from "./running-sections.js";
import { formatAge, runningInventory } from "./inbox-model.js";
import { nodeAttention } from "./nodes-model.js";
import { Status } from "../studio/primitives/Status.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import { Button } from "../Button.js";
import { ChildCardStrip } from "./ChildCardStrip.js";
import { SharedNotes } from "./SharedNotes.js";
import { useAgentsInbox, useNow } from "./use-agents-inbox.js";
import { AgentSessionMenu } from "./AgentSessionMenu.js";
import { SpaceTree } from "./SpaceTree.js";
import { BroadcastComposer } from "./BroadcastComposer.js";
import type { BroadcastTarget } from "./broadcast-model.js";
import type { AgentsClient } from "./agents-client.js";
import { muted, border } from "./agent-styles.js";

export type RunningView = "cards" | "tree";

const LAST_LINE: Record<ReturnType<typeof nodeAttention>, string> = { needs_you: "?", working: "✻", failed: "✗", done: "✓", idle: "·" };
const BROADCAST_MAX = 20;

function RunningGroup({ root, childNodes, computerId, computerName, client, now, notesOpen, selection, onToggleNotes, onNotice, onOpenNode }: {
  root: AgentNode;
  childNodes: AgentNode[];
  computerId: string;
  computerName: string;
  client: AgentsClient | null;
  now: number;
  notesOpen: boolean;
  /** Present while "Send to several" is on. */
  selection: { checked: boolean; disabled: boolean; toggle(): void } | null;
  onToggleNotes(): void;
  onNotice(notice: { text: string; undo?: () => void } | null): void;
  onOpenNode(node: AgentNode, computerId: string): void;
}) {
  const attention = nodeAttention(root);
  return <li className={`w-full min-w-0 rounded-xl border p-3 ${childNodes.length || notesOpen ? "" : "max-w-[248px]"}`}
    style={border} data-testid="running-group">
    <div className="flex items-start gap-2 text-xs">
      <Status status={attention === "needs_you" ? "needs-you" : attention} />
      {selection ? <input type="checkbox" aria-label={`Select ${root.name}`} checked={selection.checked} disabled={selection.disabled} onChange={selection.toggle} /> : null}
      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onOpenNode(root, computerId)}>
        <span className="flex items-center gap-1">
          <span className="min-w-0 flex-1 truncate font-medium">{root.name}</span>
          <span className="shrink-0" style={muted}>{formatAge(root.createdAt, now)}</span>
        </span>
        <span className="mt-1 flex items-center gap-1" style={muted}>
          {root.harness && isAgentMarkKind(root.harness) ? <span aria-hidden><AgentMark agent={root.harness} /></span> : null}
          <span className="truncate">{[root.harness, computerName].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="mt-1 block truncate font-mono" style={muted}>{LAST_LINE[attention]} {root.statusMessage ?? ATTENTION_LABEL[attention]}</span>
      </button>
      {client ? <button type="button" className="text-[11px] underline" style={muted} onClick={onToggleNotes}>Notes</button> : null}
      {client ? <AgentSessionMenu node={root} client={client} onNotice={onNotice} onOpen={(node) => onOpenNode(node, computerId)} /> : null}
    </div>
    {client ? <ChildCardStrip childNodes={childNodes} now={now} computerName={computerName}
      onOpen={(child) => onOpenNode(child, computerId)}
      onSend={(child, text) => client.nodes.send(child.id, text)} /> : null}
    {client && notesOpen ? <SharedNotes client={client} nodeId={root.id} /> : null}
  </li>;
}

/**
 * 3c.1 Running: spawned agents across the connected computers, with child
 * strips (80.3), needs-you first. Empty: L6.1 "Nothing running" + New agent.
 */
export function RunningTab({ store, onOpenNode, onNewAgent, display, grouping = "Status", scope = null }: {
  store: AgentsInboxStore;
  display?: { view: RunningView; setView(view: RunningView): void };
  grouping?: RunningGrouping;
  scope?: string | null;
  onOpenNode(node: AgentNode, computerId: string): void;
  onNewAgent?: () => void;
}) {
  const allComputers = useAgentsInbox(store);
  const computers = useMemo(() => scope === null ? allComputers : allComputers.filter((computer) => computer.computerId === scope), [allComputers, scope]);
  const now = useNow(15_000);
  const [notesFor, setNotesFor] = useState<string | null>(null);
  const [localView, setLocalView] = useState<RunningView>("cards");
  const view = display?.view ?? localView;
  const setView = display?.setView ?? setLocalView;
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  // 3c.6 "Send to several": selected agents across computers, at most 20.
  const [selected, setSelected] = useState<BroadcastTarget[] | null>(null);
  const projectKey = grouping === "Project" && view === "cards"
    ? JSON.stringify(computers.filter((computer) => Object.keys(computer.nodes).length).map((computer) =>
      [computer.computerId, [...new Set(Object.values(computer.nodes).map((node) => node.workspaceId))].sort()])) : "";
  const { projects, retry: retryProjects } = useRunningProjects(store, projectKey);
  const sections = useMemo(() => runningSections(computers, grouping, projects), [computers, grouping, projects]);
  const { count, unavailable } = runningInventory(computers);
  const availability = count === null && <div role="status" className="flex items-center justify-center gap-2 p-4 text-xs" style={muted}>
    {unavailable.length ? <>
      <span>Running agents unavailable on {unavailable.map((computer) => computer.name).join(", ")}</span>
      <Button tone="studio" variant="outline" size="sm" onClick={() => unavailable.forEach((computer) => store.retry(computer.computerId))}>Retry</Button>
    </> : "Loading running agents…"}
  </div>;
  if (sections.length === 0) {
    if (count === null) return availability;
    return <div role="status" className="flex flex-col items-center gap-2 p-10 text-center text-xs" data-testid="running-empty">
      <Network size={16} aria-hidden="true" style={muted} />
      <p className="text-sm font-medium">Nothing running</p>
      <p style={muted}>Start an agent to see it here.</p>
      {onNewAgent ? <Button tone="studio" variant="outline" size="sm" onClick={onNewAgent}>New agent</Button> : null}
    </div>;
  }
  const toolbar = <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-xs">
    {(["cards", "tree"] as const).map((entry) => <Button key={entry} tone="studio" size="sm"
      variant={view === entry ? "secondary" : "ghost"} aria-pressed={view === entry}
      onClick={() => setView(entry)}>{entry === "cards" ? "Cards" : "Space tree"}</Button>)}
    <Button tone="studio" size="sm" variant={selected ? "secondary" : "ghost"} aria-pressed={selected !== null}
      onClick={() => setSelected(selected ? null : [])}>Send to several</Button>
    {notice ? <p role="status" className="ml-auto" style={muted}>{notice.text}{notice.undo ? <> · <button type="button" className="underline" onClick={notice.undo}>Undo</button></> : null}</p> : null}
  </div>;
  if (view === "tree") {
    return <div>{toolbar}{availability}<div className="p-3">{computers.map((computer) => {
      const nodes = Object.values(computer.nodes);
      return nodes.length ? <SpaceTree key={computer.computerId} nodes={nodes} computerName={computer.name} now={now}
        onOpen={(node) => onOpenNode(node, computer.computerId)} /> : null;
    })}</div></div>;
  }
  const toggle = (target: BroadcastTarget) => setSelected((current) => {
    if (!current) return current;
    return current.some((entry) => entry.nodeId === target.nodeId && entry.computerId === target.computerId)
      ? current.filter((entry) => !(entry.nodeId === target.nodeId && entry.computerId === target.computerId))
      : current.length >= BROADCAST_MAX ? current : [...current, target];
  });
  return <div>{toolbar}{availability}
    {selected ? <div className="pt-2"><BroadcastComposer targets={selected} clientFor={(id) => store.clientFor(id)} onClose={() => setSelected(null)} /></div> : null}
    {projects && [...projects.values()].some((entry) => entry === null) ? <div role="status" className="flex items-center gap-2 px-4 text-xs" style={muted}>
      Project information unavailable <Button tone="studio" size="sm" variant="outline" onClick={retryProjects}>Retry projects</Button>
    </div> : null}
    <div className="flex flex-col gap-5 p-4">
      {sections.map(({ key, label, attention, groups: sectionGroups }) => <section key={key}>
        <h2 className="mb-2 flex items-center gap-2 text-sm font-medium">
          {attention ? <span aria-hidden><Status status={attention === "needs_you" ? "needs-you" : attention} /></span> : null}
          {label} <span className="text-xs" style={muted}>{sectionGroups.length}</span>
        </h2>
        <ul className="flex flex-wrap items-start gap-3" aria-label={label}>
          {sectionGroups.map(({ root, children, computer }) => {
            const key = `${computer.computerId}:${root.id}`;
            const target = { computerId: computer.computerId, nodeId: root.id, name: root.name };
            const checked = Boolean(selected?.some((entry) => entry.nodeId === root.id && entry.computerId === computer.computerId));
            const live = root.state === "live" || root.state === "starting";
            return <RunningGroup key={key} root={root} childNodes={children} computerId={computer.computerId} computerName={computer.name}
              client={store.clientFor(computer.computerId)} now={now} notesOpen={notesFor === key}
              selection={selected ? { checked, disabled: !checked && (!live || selected.length >= BROADCAST_MAX), toggle: () => toggle(target) } : null}
              onToggleNotes={() => setNotesFor(notesFor === key ? null : key)} onNotice={setNotice} onOpenNode={onOpenNode} />;
          })}
        </ul>
      </section>)}
    </div>
  </div>;
}
