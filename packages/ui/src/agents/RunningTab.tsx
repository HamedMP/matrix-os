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
import { muted } from "./agent-styles.js";
import "./agents-page.css";

export type RunningView = "cards" | "tree" | "list";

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
  // Figma Studio/Terminal card: needs-you cards say so; the others show their age (failed in red).
  const meta = attention === "needs_you" ? ATTENTION_LABEL.needs_you : formatAge(root.createdAt, now);
  return <li className="agents-card" data-wide={childNodes.length || notesOpen ? "true" : undefined}
    data-selectable={selection ? "true" : undefined} data-testid="running-group">
    {selection ? <input type="checkbox" className="agents-card-select" aria-label={`Select ${root.name}`} checked={selection.checked} disabled={selection.disabled} onChange={selection.toggle} /> : null}
    <button type="button" className="agents-card-open" onClick={() => onOpenNode(root, computerId)}>
      <span className="agents-card-row">
        <Status status={attention === "needs_you" ? "needs-you" : attention} />
        <span className="agents-card-name">{root.name}</span>
        <span className="agents-card-meta" data-tone={attention}>{meta}</span>
      </span>
      <span className="agents-card-source">
        {root.harness && isAgentMarkKind(root.harness) ? <span aria-hidden><AgentMark agent={root.harness} /></span> : null}
        <span>{[root.harness, computerName].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="agents-card-line">{LAST_LINE[attention]} {root.statusMessage ?? ATTENTION_LABEL[attention]}</span>
    </button>
    {client ? <span className="agents-card-tools">
      <button type="button" className="agents-card-tool" aria-pressed={notesOpen} onClick={onToggleNotes}>Notes</button>
      <AgentSessionMenu node={root} client={client} onNotice={onNotice} onOpen={(node) => onOpenNode(node, computerId)} />
    </span> : null}
    {client ? <ChildCardStrip childNodes={childNodes} now={now} computerName={computerName}
      onOpen={(child) => onOpenNode(child, computerId)}
      onSend={(child, text) => client.nodes.send(child.id, text)} /> : null}
    {client && notesOpen ? <SharedNotes client={client} nodeId={root.id} /> : null}
  </li>;
}

/** The Running display the Agents page header drives: cards or Space tree, and "Send to several". */
export interface RunningDisplay {
  view: RunningView;
  setView(view: RunningView): void;
  selecting: boolean;
  setSelecting(on: boolean): void;
}

/**
 * 3c.1 Running: spawned agents across the connected computers, grouped like Figma (Needs you, Working,
 * Failed, Done today) as 248 px terminal cards with child strips (80.3). Empty: L6.1 "Nothing running".
 * On the Agents page the header's More menu switches views; standalone, a small toolbar does.
 */
export function RunningTab({ store, onOpenNode, onNewAgent, display, grouping = "Status", scope = null, workingOnly = false }: {
  store: AgentsInboxStore;
  workingOnly?: boolean;
  display?: RunningDisplay;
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
  const [localSelecting, setLocalSelecting] = useState(false);
  const view = display?.view ?? localView;
  const setView = display?.setView ?? setLocalView;
  const selecting = display?.selecting ?? localSelecting;
  const setSelecting = display?.setSelecting ?? setLocalSelecting;
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  // 3c.6 "Send to several": selected agents across computers, at most 20.
  const [picked, setPicked] = useState<BroadcastTarget[]>([]);
  const selected = selecting ? picked : null;
  const stopSelecting = () => { setSelecting(false); setPicked([]); };
  const projectKey = grouping === "Project" && view === "cards"
    ? JSON.stringify(computers.filter((computer) => Object.keys(computer.nodes).length).map((computer) =>
      [computer.computerId, [...new Set(Object.values(computer.nodes).map((node) => node.workspaceId))].sort()])) : "";
  const { projects, retry: retryProjects } = useRunningProjects(store, projectKey);
  const sections = useMemo(() => {
    const groups = runningSections(computers, grouping, projects);
    return workingOnly ? groups.filter(group => group.attention === "working") : groups;
  }, [computers, grouping, projects, workingOnly]);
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
      <p className="text-sm font-medium">{workingOnly ? "No agents working" : "Nothing running"}</p>
      <p style={muted}>Start an agent to see it here.</p>
      {onNewAgent ? <Button tone="studio" variant="outline" size="sm" onClick={onNewAgent}>New agent</Button> : null}
    </div>;
  }
  const noticeLine = notice ? <p role="status" className="agents-running-notice">{notice.text}{notice.undo ? <> · <button type="button" className="underline" onClick={notice.undo}>Undo</button></> : null}</p> : null;
  // Standalone: the view toggles. On the page: only a "Back to cards" bar while a non-default view is on.
  const toolbar = !display ? <div className="agents-running-toolbar">
    {(["cards", "tree"] as const).map((entry) => <Button key={entry} tone="studio" size="sm"
      variant={view === entry ? "secondary" : "ghost"} aria-pressed={view === entry}
      onClick={() => setView(entry)}>{entry === "cards" ? "Cards" : "Space tree"}</Button>)}
    <Button tone="studio" size="sm" variant={selected ? "secondary" : "ghost"} aria-pressed={selected !== null}
      onClick={() => (selected ? stopSelecting() : setSelecting(true))}>Send to several</Button>
    {noticeLine}
  </div> : view === "tree" ? <div className="agents-running-toolbar">
    <Button tone="studio" size="sm" variant="ghost" onClick={() => setView("cards")}>Back to cards</Button>
    {noticeLine}
  </div> : noticeLine ? <div className="agents-running-toolbar">{noticeLine}</div> : null;
  if (view === "tree") {
    return <div>{toolbar}{availability}<div className="agents-running">{computers.map((computer) => {
      const nodes = Object.values(computer.nodes);
      return nodes.length ? <SpaceTree key={computer.computerId} nodes={nodes} computerName={computer.name} now={now}
        onOpen={(node) => onOpenNode(node, computer.computerId)} /> : null;
    })}</div></div>;
  }
  const toggle = (target: BroadcastTarget) => setPicked((current) =>
    current.some((entry) => entry.nodeId === target.nodeId && entry.computerId === target.computerId)
      ? current.filter((entry) => !(entry.nodeId === target.nodeId && entry.computerId === target.computerId))
      : current.length >= BROADCAST_MAX ? current : [...current, target]);
  return <div>{toolbar}{availability}
    {selected ? <BroadcastComposer targets={selected} clientFor={(id) => store.clientFor(id)} onClose={stopSelecting} /> : null}
    {projects && [...projects.values()].some((entry) => entry === null) ? <div role="status" className="agents-running-toolbar" style={muted}>
      Project information unavailable <Button tone="studio" size="sm" variant="outline" onClick={retryProjects}>Retry projects</Button>
    </div> : null}
    <div className="agents-running" data-selecting={selected ? "true" : undefined}>
      {sections.map(({ key, label, attention, groups: sectionGroups }) => <section key={key} className="agents-group">
        <h2 className="agents-group-title">
          {attention ? <span aria-hidden><Status status={attention === "needs_you" ? "needs-you" : attention} /></span> : null}
          {label} <span className="agents-group-count">{sectionGroups.length}</span>
        </h2>
        <ul className="agents-cards" aria-label={label}>
          {sectionGroups.map(({ root, children, computer }) => {
            const key = `${computer.computerId}:${root.id}`;
            const target = { computerId: computer.computerId, nodeId: root.id, name: root.name };
            const checked = Boolean(selected?.some((entry) => entry.nodeId === root.id && entry.computerId === computer.computerId));
            const live = root.state === "live" || root.state === "starting";
            return <RunningGroup key={key} root={root} childNodes={children} computerId={computer.computerId} computerName={computer.name}
              client={store.clientFor(computer.computerId)} now={now} notesOpen={notesFor === key}
              selection={selected && live ? { checked, disabled: !checked && selected.length >= BROADCAST_MAX, toggle: () => toggle(target) } : null}
              onToggleNotes={() => setNotesFor(notesFor === key ? null : key)} onNotice={setNotice} onOpenNode={onOpenNode} />;
          })}
        </ul>
      </section>)}
    </div>
  </div>;
}
