import { sidebarLiveFolder } from "./sidebar-live-folder.js";
import { identifyAgent, resolveTerminalAgentStatus } from "@matrix-os/contracts/terminal-agent-status";
import { tabAgentStatus } from "../../terminal-agents/agent-status.js";
import { terminalFactsKey } from "../../terminal-agents/attention.js";
import { matchingTerminalSidebarFacts, type TerminalEventsState } from "../../terminal-agents/events-state.js";
import type { SidebarTerminalSource } from "./sidebar-model.js";
import { terminalDisplayName } from "./terminal-display-name.js";
import { presenceFromAgentStatus, type StudioTerminalPresence } from "./terminal-presence.js";

/** A host supplies only the connected event state for the same verified runtime as the listed terminals. */
export type ScopedHostedTerminalEvents = Pick<TerminalEventsState, "connected" | "tabs">;

/** Joins display facts by current canonical ref and incarnation, retaining the exact open and selection keys. */
export function hostedSidebarProjection(terminals: readonly SidebarTerminalSource[], events: ScopedHostedTerminalEvents | null, nowMs: number) {
  const matched = new Map<string, NonNullable<ReturnType<typeof matchingTerminalSidebarFacts>>>();
  if (events?.connected) {
    for (const terminal of terminals) {
      const event = events.tabs[terminal.id];
      if (!event || terminalFactsKey(event.ref) !== terminal.id) continue;
      const facts = matchingTerminalSidebarFacts(events, { ...event.ref, incarnation: terminal.incarnation });
      if (facts) matched.set(terminal.id, facts);
    }
  }
  const titles = new Map<string, string>();
  const presences = new Map<string, StudioTerminalPresence>();
  const projected = terminals.map((terminal): SidebarTerminalSource => {
    const facts = matched.get(terminal.id);
    const event = events?.tabs[terminal.id];
    const foreground = facts?.foreground;
    const agent = identifyAgent(foreground?.agent ?? foreground?.name);
    const parent = facts?.parent;
    const parentTerminalId = parent && parent.key !== terminal.id && matched.get(parent.key)?.incarnation === parent.incarnation ? parent.key : null;
    const tab = facts?.workspaceTab ?? terminal.workspaceTab;
    const currentFolder = events?.connected && event?.state === "live" && terminalFactsKey(event.ref) === terminal.id && event.currentFolder !== undefined
      ? sidebarLiveFolder(terminal.incarnation, event.currentFolder)
      : terminal.currentFolder;
    const title = terminalDisplayName({
      tabName: tab ? tab.tabName : terminal.herdrTab,
      agentSessionTitle: facts?.agentSessionTitle,
      cwd: currentFolder ?? terminal.cwd,
      paneId: terminal.id,
    });
    titles.set(terminal.id, title);
    // Older gateways never send `sidebar`. Keep their status within this verified runtime, without carrying names or
    // foreground metadata. An explicit clear or a different incarnation cannot take the compatibility path.
    const presence = facts && event ? presenceFromAgentStatus(tabAgentStatus(event, { nowMs }))
      : events?.connected && event?.state === "live" && event.sidebar === undefined && terminalFactsKey(event.ref) === terminal.id
        ? { status: tabAgentStatus(event, { nowMs }).status, agent: null, program: null, activity: null }
        : null;
    if (presence) {
      const program = foreground ? resolveTerminalAgentStatus({ foreground }, { nowMs }).program : null;
      presences.set(terminal.id, { ...presence, agent, program });
    }
    return {
      ...terminal, title, currentFolder, ...(tab ? { workspaceTab: tab } : {}), agentSessionTitle: facts?.agentSessionTitle ?? null,
      parentTerminalId, agent, foregroundAgent: agent, process: foreground?.name ?? null,
      ...(presence ? { status: presence.status } : {}),
      ...(presence && "lastReplyAt" in presence ? { lastReplyAt: presence.lastReplyAt } : {}),
    };
  });
  for (const terminal of projected) {
    if (!terminal.parentTerminalId) continue;
    const parent = presences.get(terminal.parentTerminalId);
    if (parent && (parent.children?.length ?? 0) < 64) {
      (parent.children ??= []).push({ id: terminal.id, title: terminal.title, status: terminal.status, agent: terminal.agent });
    }
  }
  return {
    terminals: projected,
    titleOf: (id: string | undefined) => id ? titles.get(id) ?? null : null,
    presenceOf: (id: string | undefined) => id ? presences.get(id) ?? null : null,
  };
}
