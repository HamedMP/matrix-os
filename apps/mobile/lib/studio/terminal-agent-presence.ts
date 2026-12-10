import type { MergedInbox, MergedInboxItem, SessionStatus, StudioComputer, SummaryState } from "@matrix-os/contracts/mobile";
import type { TerminalAgentBlockKind, TerminalAgentStatusKind } from "@matrix-os/contracts/terminal-agent-status";
import { tabAgentStatus, type TerminalEventsState } from "@matrix-os/ui/terminal-agents";

export const TERMINAL_PRESENCE_SOURCE = "terminal_presence";

const SESSION_STATUS: Record<TerminalAgentStatusKind, SessionStatus> = {
  "needs-you": "needs_you", working: "working", failed: "failed", done: "done", idle: "idle",
};
const BLOCK_KIND: Record<TerminalAgentBlockKind, string> = {
  permission: "permission", question: "question", auth: "auth", limit: "out_of_usage",
};

/** Use owner-scoped facts to decorate known terminals, without adding inventory rows or actionable approvals. */
export function mergeTerminalAgentPresence(
  computers: readonly StudioComputer[],
  states: Readonly<Record<string, SummaryState>>,
  events: Readonly<Record<string, TerminalEventsState | undefined>>,
  inbox: MergedInbox,
  now: number,
) {
  const nextStates = { ...states };
  const attention: MergedInboxItem[] = [];
  // Both sources are bounded by the existing per-computer inbox/session caps.
  const alreadyListed = new Set(inbox.needsYou.filter((row) => row.sessionRef).map((row) => `${row.computerId}/${row.sessionRef}`));

  for (const computer of computers) {
    const state = states[computer.id];
    const stream = events[computer.id];
    if (state?.kind !== "ok" || !stream) continue;

    const { summary } = state;
    const sessions = summary.sessions.map((session) => {
      const tab = stream.tabs[session.id];
      if (session.kind !== "terminal" || !tab || (!tab.agentFacts && !tab.agentStatus && tab.state !== "finished")) return session;
      const presence = tabAgentStatus(tab, { nowMs: now });
      const status = SESSION_STATUS[presence.status];
      const agent = presence.agent ?? session.agent;
      const current = stream.connected && !presence.stale;
      const ref = `${computer.id}/${session.id}`;
      if ((status === "needs_you" || status === "failed") && !alreadyListed.has(ref)) {
        const kind = presence.kind ? `terminal.${BLOCK_KIND[presence.kind]}` : "terminal";
        attention.push({
          id: `terminal/${session.id}`, source: TERMINAL_PRESENCE_SOURCE, kind,
          state: status, title: session.name, actor: { name: agent ?? "Terminal" },
          sessionRef: session.id, createdAt: presence.reportedAt ?? 0, revision: 0,
          ...(current ? {} : { preview: "Last known status" }),
          computerId: computer.id, computerLabel: computer.label,
        });
      }
      return !current || (status === session.status && agent === session.agent) ? session : { ...session, status, agent };
    });
    if (sessions.every((session, index) => session === summary.sessions[index])) continue;
    nextStates[computer.id] = {
      kind: "ok",
      summary: { ...summary, sessions, running: sessions.filter((row) => row.status === "working").length, needsYou: sessions.filter((row) => row.status === "needs_you").length },
    };
  }

  const needsYou = attention.length > 0
    ? [...inbox.needsYou, ...attention].sort((a, b) => sortableTime(a) - sortableTime(b) || a.id.localeCompare(b.id))
    : inbox.needsYou;
  return { states: nextStates, inbox: attention.length > 0 ? { ...inbox, needsYou } : inbox };
}

function sortableTime(row: MergedInboxItem): number {
  return row.source === TERMINAL_PRESENCE_SOURCE && row.createdAt === 0 ? Number.MAX_SAFE_INTEGER : row.createdAt;
}
