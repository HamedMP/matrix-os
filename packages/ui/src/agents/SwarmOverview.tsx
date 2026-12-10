import { useMemo, useState, type KeyboardEvent } from "react";
import { Laptop, Plus, Search, Server } from "lucide-react";
import { isNeedsYou, type ActivityInboxItem, type AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { Button } from "../Button.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Status } from "../studio/primitives/Status.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { approvalFor, type InboxOpenHandler } from "./inbox-actions.js";
import { formatAge, type ComputerInboxState } from "./inbox-model.js";
import { nodeAttention, type NodeAttention } from "./nodes-model.js";
import { useAgentsInbox, useNow } from "./use-agents-inbox.js";
import { useRunningProjects } from "./running-projects.js";
import "./agents-page.css";

type Filter = "all" | "needs_you" | "working" | "done" | "failed";
const FILTERS: ReadonlyArray<{ id: Filter; label: string }> = [
  { id: "all", label: "All" }, { id: "needs_you", label: "Needs you" }, { id: "working", label: "Working" }, { id: "done", label: "Done" }, { id: "failed", label: "Failed" },
];
const PILL: Record<NodeAttention, { label: string; tone: "needs-you" | "working" | "done" | "failed" | "neutral" }> = {
  needs_you: { label: "Needs you", tone: "needs-you" }, working: { label: "Working", tone: "working" }, done: { label: "Done", tone: "done" },
  failed: { label: "Failed", tone: "failed" }, idle: { label: "Idle", tone: "neutral" },
};
/** "Connected · 18 ms" (Figma 5.2 computer headers); the route kind arrives with the computers inventory. */
export function connectionDetail(computer: Pick<ComputerInboxState, "connection" | "latencyMs">): string {
  const state = { live: "Connected", connecting: "Connecting", reconnecting: "Reconnecting", offline: "Offline" }[computer.connection];
  return computer.connection === "live" && computer.latencyMs !== undefined ? `${state} · ${Math.round(computer.latencyMs)} ms` : state;
}

const STATUS = { needs_you: "needs-you", working: "working", done: "done", failed: "failed", idle: "idle" } as const;

/** The open needs-you inbox item that points at this agent's terminal, if any. */
function questionFor(computer: ComputerInboxState, node: AgentNode): ActivityInboxItem | null {
  return Object.values(computer.items).find((item) => item.state === "open" && isNeedsYou(item.kind)
    && (item.target.kind === "terminal" || item.target.kind === "approval")
    && item.target.workspaceId === node.workspaceId && item.target.tabId === node.tabId) ?? null;
}

function Question({ store, computer, node, item, onOpen, jumpKey }: { store: AgentsInboxStore; computer: ComputerInboxState; node: AgentNode; item: ActivityInboxItem; onOpen: InboxOpenHandler; /** ⌘J label on the first waiting agent's Jump. */ jumpKey?: string }) {
  const [reply, setReply] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const approval = approvalFor(store, { item, computerId: computer.computerId, computerName: computer.name }, "swarm");
  const open = () => onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId: computer.computerId, item });
  async function send() {
    const text = reply.trim();
    const client = store.clientFor(computer.computerId);
    if (!text || !client) return;
    setState("sending");
    try {
      await client.nodes.send(node.id, text);
      setReply("");
      setState("sent");
    } catch (failure: unknown) {
      console.warn("[agents] swarm reply failed:", failure instanceof Error ? failure.name : "unknown_error");
      setState("failed");
    }
  }
  return <div role="group" aria-label={`${node.name} needs you`} className="agents-swarm-question">
    {/* An approval card already shows its command (Figma 5.2); the line is for questions. */}
    {approval ? null : <p>{item.preview ?? item.title}</p>}
    <div className="agents-swarm-question-actions">
      {approval}
      <input aria-label={`Reply to ${node.name}`} className="agents-swarm-reply" value={reply} maxLength={4000} disabled={state === "sending"}
        placeholder={state === "sent" ? "Sent · it reads your reply in its terminal" : `Reply to ${node.harness ?? node.name}…`}
        onChange={(event) => { setReply(event.target.value); if (state !== "idle") setState("idle"); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void send(); } }} />
      <Button tone="studio" size="sm" variant="ghost" aria-label={`Jump to ${node.name}`} onClick={open}>Jump{jumpKey ? <kbd className="agents-swarm-kbd">{jumpKey}</kbd> : null}</Button>
    </div>
    {state === "failed" ? <p role="alert" className="agents-swarm-error">Couldn't send the reply. Try again.</p> : null}
  </div>;
}

/**
 * Figma 5.2 Swarm overview (`3061:16356`): every agent on every computer as one list, grouped by computer,
 * with status filters and search. A waiting agent shows its question inline: answer it, approve it, or jump to it.
 */
export function SwarmOverview({ store, onOpen, onNewTask }: { store: AgentsInboxStore; onOpen: InboxOpenHandler; onNewTask?: () => void }) {
  const computers = useAgentsInbox(store);
  const now = useNow(15_000);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const all = useMemo(() => computers.flatMap((computer) => Object.values(computer.nodes).filter((node) => !node.archived)
    .map((node) => ({ computer, node, attention: nodeAttention(node) }))), [computers]);
  const counts = useMemo(() => {
    const result: Record<Filter, number> = { all: all.length, needs_you: 0, working: 0, done: 0, failed: 0 };
    for (const row of all) if (row.attention !== "idle") result[row.attention] += 1;
    return result;
  }, [all]);
  const needle = query.trim().toLowerCase();
  const visible = all.filter((row) => (filter === "all" || row.attention === filter)
    && (!needle || [row.node.name, row.node.harness ?? "", row.computer.name].some((text) => text.toLowerCase().includes(needle))));
  const computerCount = computers.filter((computer) => Object.keys(computer.nodes).length > 0).length;
  // Figma 5.2 rows read "name  project · branch": the project comes from each computer's terminal workspaces.
  const projectKey = JSON.stringify(computers.filter((computer) => Object.keys(computer.nodes).length).map((computer) =>
    [computer.computerId, [...new Set(Object.values(computer.nodes).map((node) => node.workspaceId))].sort()]));
  const { projects } = useRunningProjects(store, projectKey);
  // Figma 5.2: ⌘J (Ctrl+J off macOS) jumps to the first agent waiting on you, while focus is in Swarm.
  const firstWaiting = visible.find((row) => row.attention === "needs_you");
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  function onKeyDown(event: KeyboardEvent) {
    if (!firstWaiting || event.key.toLowerCase() !== "j" || !(mac ? event.metaKey : event.ctrlKey) || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const { computer, node } = firstWaiting;
    onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId: computer.computerId });
  }

  return <section aria-label="Swarm" className="agents-swarm" onKeyDown={onKeyDown}>
    <header className="agents-swarm-head">
      <h2>Swarm</h2>
      <span className="agents-swarm-meta">{all.length} {all.length === 1 ? "agent" : "agents"} · {computerCount} {computerCount === 1 ? "computer" : "computers"}</span>
      <div className="agents-swarm-filters" role="radiogroup" aria-label="Show">
        {FILTERS.map((entry) => <button key={entry.id} type="button" role="radio" aria-checked={filter === entry.id} className="agents-swarm-filter"
          onClick={() => setFilter(entry.id)}>{entry.label} <span>{counts[entry.id]}</span></button>)}
      </div>
      <label className="agents-swarm-search">
        <Search aria-hidden size={14} />
        <input type="search" aria-label="Filter agents" placeholder="Filter agents" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {onNewTask ? <Button tone="studio" size="sm" onClick={onNewTask}><Plus aria-hidden size={14} />New task</Button> : null}
    </header>
    {computers.map((computer) => {
      const rows = visible.filter((row) => row.computer.computerId === computer.computerId);
      if (rows.length === 0) return null;
      return <section key={computer.computerId} aria-label={computer.name} className="agents-swarm-group">
        <h3 className="agents-swarm-group-head">{/mac|laptop|local/i.test(`${computer.computerId} ${computer.name}`)
          ? <Laptop aria-hidden size={16} /> : <Server aria-hidden size={16} />}<span>{computer.name}</span>
          <span className="agents-swarm-group-detail">{connectionDetail(computer)}</span>
          <small>{rows.length} {rows.length === 1 ? "agent" : "agents"}</small></h3>
        <ul>
          {rows.map(({ node, attention }) => {
            const item = attention === "needs_you" ? questionFor(computer, node) : null;
            return <li key={node.id} className="agents-swarm-row">
              <button type="button" className="agents-swarm-line" onClick={() => onOpen({ kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId }, { computerId: computer.computerId })}>
                <Status status={STATUS[attention]} />
                {node.harness && isAgentMarkKind(node.harness) ? <span aria-hidden><AgentMark agent={node.harness} /></span> : <span className="agents-swarm-nomark" aria-hidden />}
                <span className="agents-swarm-name">{node.name}</span>
                <span className="agents-swarm-harness">{[projects?.get(computer.computerId)?.get(node.workspaceId), node.harness].filter(Boolean).join(" · ")}</span>
                <span className="agents-swarm-status">{node.statusMessage ?? ""}</span>
                <span className="agents-swarm-age">{formatAge(node.lastProgressAt, now)}</span>
                <Pill tone={PILL[attention].tone}>{PILL[attention].label}</Pill>
              </button>
              {item ? <Question store={store} computer={computer} node={node} item={item} onOpen={onOpen}
                jumpKey={firstWaiting?.node === node ? (mac ? "⌘J" : "Ctrl+J") : undefined} /> : null}
            </li>;
          })}
        </ul>
      </section>;
    })}
    {visible.length === 0 ? <p role="status" className="agents-swarm-empty">{all.length === 0 ? "No agents running." : "No agents match."}</p> : null}
  </section>;
}
