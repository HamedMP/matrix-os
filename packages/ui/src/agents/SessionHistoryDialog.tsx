import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { Dialog } from "../Dialog.js";
import { Button } from "../Button.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import { Pill } from "../studio/primitives/Pill.js";
import { isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import type { InboxOpenHandler } from "./inbox-actions.js";
import { useAgentsInbox } from "./use-agents-inbox.js";
import { useRunningProjects } from "./running-projects.js";
import "./agents-page.css";

interface SessionRow { node: AgentNode; computerId: string; computerName: string }

/** "Today", "Yesterday", or "Nov 30" (Figma 17.8 dates). */
export function sessionDay(iso: string, now = new Date()): string {
  const day = new Date(iso);
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(now) - start(day)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString("en", { month: "short", day: "numeric" });
}

const MAX_ROWS = 200;

/**
 * Figma 17.8 Session history (`3086:35034`): every agent session on every computer, newest first, searchable.
 * Open jumps to its terminal; an archived session is restored first. Chats join this list with WS-5's history.
 */
/** Figma 17.8 subline: "matrix-os · Main computer · finished"; a failure without an exit code says "failed", never "exit ?". */
export function sessionDetail(node: Pick<AgentNode, "state" | "exitCode">, computerName: string, project: string | null): string {
  const state = node.state === "live" || node.state === "starting" ? "running"
    : node.exitCode !== null && node.exitCode !== 0 ? `exit ${node.exitCode}` : node.state === "failed" ? "failed" : "finished";
  return [project, computerName, state].filter(Boolean).join(" · ");
}

export function SessionHistoryDialog({ open, onClose, store, onOpen }: {
  open: boolean;
  onClose(): void;
  store: AgentsInboxStore;
  onOpen: InboxOpenHandler;
}) {
  const computers = useAgentsInbox(store);
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState<readonly SessionRow[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const restoreInFlight = useRef<{ dismissed: boolean } | null>(null);
  const computerKey = computers.map((computer) => computer.computerId).join("|");
  // The archived list is read when the dialog opens or the computers change, not on every stream frame.
  const latestComputers = useRef(computers);
  latestComputers.current = computers;

  useLayoutEffect(() => () => {
    if (restoreInFlight.current) restoreInFlight.current.dismissed = true;
  }, [open, store]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void Promise.all(latestComputers.current.map(async (computer) => {
      const client = store.clientFor(computer.computerId);
      if (!client) return [];
      try {
        const { nodes } = await client.sessions.listArchived();
        return nodes.map((node) => ({ node, computerId: computer.computerId, computerName: computer.name }));
      } catch (failure: unknown) {
        console.warn("[agents] archived sessions unavailable:", failure instanceof Error ? failure.name : "unknown_error");
        return [];
      }
    })).then((lists) => { if (live) setArchived(lists.flat()); });
    return () => { live = false; };
  }, [open, computerKey, store]);

  // Figma 17.8 sublines lead with the project ("matrix-os · Main computer"), read from each computer's workspaces.
  const projectKey = open ? JSON.stringify(computers.map((computer) =>
    [computer.computerId, [...new Set(Object.values(computer.nodes).map((node) => node.workspaceId))].sort()])) : "";
  const { projects } = useRunningProjects(store, projectKey);

  const rows = useMemo(() => {
    const current = computers.flatMap((computer) => Object.values(computer.nodes).filter((node) => !node.archived)
      .map((node) => ({ node, computerId: computer.computerId, computerName: computer.name })));
    const seen = new Set(current.map((row) => `${row.computerId}:${row.node.id}`));
    const all = [...current, ...archived.filter((row) => !seen.has(`${row.computerId}:${row.node.id}`))];
    const needle = query.trim().toLowerCase();
    return all.filter((row) => !needle || [row.node.name, row.node.harness ?? "", row.computerName].some((text) => text.toLowerCase().includes(needle)))
      .sort((a, b) => b.node.lastProgressAt.localeCompare(a.node.lastProgressAt)).slice(0, MAX_ROWS);
  }, [computers, archived, query]);

  async function openRow(row: SessionRow) {
    if (restoreInFlight.current) return;
    const key = `${row.computerId}:${row.node.id}`;
    setError(null);
    if (row.node.archived) {
      const client = store.clientFor(row.computerId);
      if (!client) return;
      const attempt = { dismissed: false };
      restoreInFlight.current = attempt;
      setRestoringId(key);
      try {
        await client.sessions.restore(row.node.id);
        setArchived((current) => current.filter((entry) => `${entry.computerId}:${entry.node.id}` !== key));
        if (attempt.dismissed) return;
      } catch (failure: unknown) {
        console.warn("[agents] restore failed:", failure instanceof Error ? failure.name : "unknown_error");
        if (!attempt.dismissed) setError(`Couldn't restore ${row.node.name}. Try again.`);
        return;
      } finally {
        restoreInFlight.current = null;
        setRestoringId(null);
      }
    }
    onOpen({ kind: "terminal", workspaceId: row.node.workspaceId, tabId: row.node.tabId }, { computerId: row.computerId });
    onClose();
  }

  return <Dialog open={open} onClose={onClose} tone="studio" aria-label="Session history" className="agents-history">
    {open ? <>
    <header className="agents-history-head">
      <h2>Session history</h2>
      <span>All computers · all harnesses</span>
    </header>
    <input type="search" aria-label="Search sessions" className="agents-history-search" autoFocus value={query}
      placeholder="Search by name, agent or computer" onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Enter" && rows[0]) { event.preventDefault(); void openRow(rows[0]); } }} />
    {error ? <p role="alert" className="agents-history-error">{error}</p> : null}
    <ul className="agents-history-list" aria-label="Sessions">
      {rows.map((row, index) => {
        const key = `${row.computerId}:${row.node.id}`;
        const restoring = restoringId === key;
        const action = restoring ? "Restoring" : row.node.archived ? "Restore" : "Open";
        const detail = sessionDetail(row.node, row.computerName, projects?.get(row.computerId)?.get(row.node.workspaceId) ?? null);
        return <li key={key} className="agents-history-row" data-first={index === 0 ? "true" : undefined}>
          {row.node.harness && isAgentMarkKind(row.node.harness) ? <span aria-hidden><AgentMark agent={row.node.harness} /></span> : <span className="agents-history-mark" aria-hidden />}
          <span className="agents-history-text">
            <span className="agents-history-name">{row.node.name}</span>
            <span className="agents-history-detail">{detail}</span>
          </span>
          {row.node.archived ? <Pill tone="neutral">Archived</Pill> : null}
          <span className="agents-history-day">{sessionDay(row.node.lastProgressAt)}</span>
          <Button tone="studio" size="sm" variant={index === 0 ? "primary" : "outline"} disabled={restoringId !== null}
            aria-label={`${action} ${row.node.name}`} aria-busy={restoring || undefined} onClick={() => void openRow(row)}>
            {restoring ? "Restoring…" : action}
          </Button>
        </li>;
      })}
      {rows.length === 0 ? <li className="agents-history-empty">{query ? "No sessions match." : "No sessions yet."}</li> : null}
    </ul>
    </> : null}
  </Dialog>;
}
