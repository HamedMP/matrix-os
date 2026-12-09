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
  children?: Array<{ id: string; title: string; status: StudioStatusKind; agent?: string | null }>;
  // Optional fields from herdr-parity's resolver (packages/contracts/src/terminal-agent-status.ts):
  /** The foreground process; Cmd+W asks only while one runs. */
  program?: { name: string; pid?: number } | null;
  /** The foreground process's live folder. */
  cwd?: string | null;
  /** Why it needs you. */
  kind?: "permission" | "question" | "auth" | null;
  /** When the status was last observed (ms); older than 10 s reads as stale. */
  observedAt?: number | null;
  /** Why-lines for the status (shown on hover). */
  explain?: readonly string[];
}

const STALE_AFTER_MS = 10_000;

/** A status not observed for 10 s is stale (dimmed, never trusted as live). */
export function presenceStale(presence: Pick<TerminalPresence, "observedAt"> | null | undefined, now = Date.now()): boolean {
  return typeof presence?.observedAt === "number" && now - presence.observedAt > STALE_AFTER_MS;
}

const NEEDS_LABEL = { permission: "Needs approval", question: "Asked a question", auth: "Needs sign-in" } as const;

/** The header's activity line: why it needs you first, then what it is doing. */
export function presenceActivity(presence: TerminalPresence | null | undefined): string | null {
  if (!presence) return null;
  const needs = presence.status === "needs-you" && presence.kind ? NEEDS_LABEL[presence.kind] : null;
  return [needs, presence.activity].filter(Boolean).join(" · ") || null;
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
