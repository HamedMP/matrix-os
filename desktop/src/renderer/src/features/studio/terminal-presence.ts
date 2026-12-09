import { sessionStatus, type StudioStatusKind, type TabBadge } from "@matrix-os/ui/studio";
import type { ShellSessionSummary } from "../../stores/shell-sessions";
import { LOCAL_TERMINAL_SESSION_PREFIX, type LocalTerminalFact } from "../../../../shared/local-terminals";
import { localFactStatus } from "../first-run/local-studio-model";

/** What a terminal shows on its tab and pane header, Herdr-style: the agent, its status and what it is doing. */
export interface TerminalPresence {
  agent: string | null;
  status: StudioStatusKind;
  activity: string | null;
  /** Terminals its agents started (Herdr children, `parent`), each with its own status. */
  children?: Array<{ id: string; title: string; status: StudioStatusKind }>;
}

/**
 * A Studio terminal's presence: This Mac / SSH terminals from herdr-core's facts (agent, status, status line,
 * program), the current computer's from its sessions (agent, live agent status, last action).
 */
export function terminalPresence(sessionName: string | undefined, sessions: readonly ShellSessionSummary[], facts: readonly LocalTerminalFact[]): TerminalPresence | null {
  if (!sessionName) return null;
  if (sessionName.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) {
    const fact = facts.find((candidate) => candidate.id === sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length));
    if (!fact) return null;
    const children = facts.filter((candidate) => candidate.parent === fact.id).map((child) => ({ id: child.id, title: child.title || child.program || "Terminal", status: localFactStatus(child) }));
    return { agent: fact.agent ?? null, status: localFactStatus(fact), activity: fact.statusMessage || fact.program || null, ...(children.length > 0 ? { children } : {}) };
  }
  const session = sessions.find((candidate) => candidate.name === sessionName);
  if (!session) return null;
  return { agent: session.agent ?? null, status: sessionStatus(session), activity: session.agent ? session.lastAction ?? null : null };
}

/** The tab badge for a status: working spins, needs-you and done get their dots. */
export function presenceBadge(status: StudioStatusKind | undefined): TabBadge {
  return status === "working" ? "working" : status === "needs-you" ? "needs-you" : status === "done" ? "done" : "none";
}
