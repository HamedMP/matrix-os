import { sessionStatus, type StudioStatusKind, type TabBadge } from "@matrix-os/ui/studio";
import type { ShellSessionSummary } from "../../lib/studio-terminal-host";
import { LOCAL_TERMINAL_SESSION_PREFIX, type LocalTerminalFact } from "../../../../shared/local-terminals";
import { childrenOf } from "@matrix-os/contracts/terminal-agent-status";
import { gatewayTerminalPresence, presenceFromAgentStatus, type SidebarTerminalSource, type StudioTerminalPresence } from "@matrix-os/ui/studio/model";
import type { TerminalTabFacts } from "@matrix-os/ui/terminal-agents";
import { localFactAgentStatus, localForegroundAgent } from "./terminal-agent-facts";

/** What a terminal shows on its tab and pane header, Herdr-style (shared with Web Studio). */
export type TerminalPresence = StudioTerminalPresence;

const STALE_AFTER_MS = 10_000;

/** A status not observed for 10 s is stale (dimmed, never trusted as live). */
export function presenceStale(presence: Pick<TerminalPresence, "observedAt" | "stale"> | null | undefined, now = Date.now()): boolean {
  if (presence?.stale !== undefined) return presence.stale;
  return typeof presence?.observedAt === "number" && now - presence.observedAt > STALE_AFTER_MS;
}

/** Shared with Web Studio (packages/ui/src/studio/model/terminal-presence.ts). */
export { presenceActivity } from "@matrix-os/ui/studio/model";

/**
 * A Studio terminal's presence: This computer / SSH terminals from herdr-core's facts (agent, status, status line,
 * program), the current computer's from its sessions (agent, live agent status, last action).
 */
export function terminalPresence(sessionName: string | undefined, sessions: readonly ShellSessionSummary[], facts: readonly LocalTerminalFact[], eventTabs: Readonly<Record<string, TerminalTabFacts>> = {}): TerminalPresence | null {
  if (!sessionName) return null;
  if (sessionName.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) {
    const fact = facts.find((candidate) => candidate.id === sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length));
    if (!fact) return null;
    // herdr-parity's resolver (packages/contracts/src/terminal-agent-status.ts): Herdr's status, program and children.
    const options = { nowMs: Date.now(), observedAtMs: null };
    const resolved = localFactAgentStatus(fact, options);
    const children = childrenOf(fact.id, facts).map((child) => {
      const status = localFactAgentStatus(child, options);
      return { id: child.id, title: child.title || status.program?.name || "Terminal", status: status.status, agent: status.agent };
    });
    // The shared mapping, so This computer terminals carry the agent's reply time (lastReplyAt) like gateway ones.
    const presence = presenceFromAgentStatus(resolved);
    const foregroundAgent = localForegroundAgent(fact);
    return { ...presence, agent: foregroundAgent === undefined ? presence.agent ?? fact.agent ?? null : foregroundAgent,
      ...(children.length > 0 ? { children } : {}) };
  }
  // Main computer: herdr-parity's agent facts from /ws/terminal/events, when the stream knows the tab.
  const live = gatewayTerminalPresence(sessionName, eventTabs, Date.now());
  if (live) return live;
  const session = sessions.find((candidate) => candidate.name === sessionName);
  if (!session) return null;
  return { agent: session.agent ?? null, status: sessionStatus(session), activity: session.agent ? session.lastAction ?? null : null };
}

/**
 * A This computer / SSH sidebar row (id = the native address) with its live presence, read by the local session name
 * (`local:<address>`): the agent, the foreground program and the agent's reply time (until-reply snoozes).
 */
export function withLocalPresence(terminal: SidebarTerminalSource, presenceOf: (sessionName: string) => TerminalPresence | null): SidebarTerminalSource {
  const presence = presenceOf(`${LOCAL_TERMINAL_SESSION_PREFIX}${terminal.id}`);
  if (!presence) return terminal;
  return {
    ...terminal, agent: presence.agent ?? terminal.agent ?? null,
    ...(presence.program?.name ? { process: presence.program.name } : {}),
    ...(presence.lastReplyAt !== undefined ? { lastReplyAt: presence.lastReplyAt } : {}),
  };
}

/** The tab badge for a status: working spins, needs-you and done get their dots. */
export function presenceBadge(status: StudioStatusKind | undefined): TabBadge {
  return status === "working" ? "working" : status === "needs-you" ? "needs-you" : status === "done" ? "done" : "none";
}
