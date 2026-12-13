import { agentTopicFromTerminalTitle, terminalDisplayLabel, terminalDisplayName } from "@matrix-os/ui/studio/model";
import {
  localComputerLabel, localMachineConnection, localMachineMeta, presenceFromAgentStatus, sidebarComputerFromTree,
  type SidebarComputerSource, type StudioStatusKind, type TreeComputer, type TreeSession,
} from "@matrix-os/ui/studio";
import type { LocalMachine, LocalTerminalFact } from "../../../../shared/local-terminals";
import { localFactAgentStatus, localForegroundAgent } from "../studio/terminal-agent-facts";

const STATUS: Record<string, StudioStatusKind> = { idle: "idle", working: "working", done: "done", blocked: "needs-you", error: "failed" };

export function localFactStatus(fact: Pick<LocalTerminalFact, "status" | "finished">): StudioStatusKind {
  if (fact.finished) return "done";
  return fact.status ? STATUS[fact.status] ?? "idle" : "idle";
}

function toSession(fact: LocalTerminalFact): TreeSession {
  const status = localFactStatus(fact);
  return { id: fact.id, title: nativeTerminalDisplayName(fact.id, fact), kind: "terminal", status, meta: status === "needs-you" ? "Needs you" : status === "failed" ? "Failed" : undefined };
}

function nativeAssignedTerminalName(fact?: LocalTerminalFact): string | undefined {
  const name = terminalDisplayLabel(fact?.terminalName);
  return fact?.terminalNameSource === "user" || (name && !/^home(?:-\d+)?$/i.test(name)) ? name : undefined;
}

function nativeTerminalTabName(fact?: LocalTerminalFact): string | undefined {
  return terminalDisplayLabel(fact?.tab?.name) ?? terminalDisplayLabel(fact?.herdrTabLabel);
}

/** Use native naming and verified folders. A legacy title may be a shell prompt. */
export function nativeTerminalDisplayName(paneId: string, fact?: LocalTerminalFact): string {
  return terminalDisplayName({
    tabName: nativeAssignedTerminalName(fact) ?? nativeTerminalTabName(fact),
    agentSessionTitle: fact?.agentSessionTitle,
    cwd: fact?.currentFolder?.cwd || (paneId.includes("/") ? fact?.folder : undefined),
    // Like Herdr: with no name, topic or folder yet, the running program ("zsh") names it before the address.
    paneId: terminalDisplayLabel(fact?.foreground?.name) ?? terminalDisplayLabel(fact?.program) ?? paneId,
  });
}

/**
 * Signed-out Studio's computers (R32): This Mac first, then each SSH machine with its own terminals.
 * A terminal on a machine has the id `<machine>/<id>`.
 */
export function localStudioComputers(platform: string, facts: readonly LocalTerminalFact[], machines: readonly LocalMachine[]): TreeComputer[] {
  const live = facts.filter((fact) => !fact.finished);
  const here = live.filter((fact) => !fact.id.includes("/")).map(toSession);
  const local: TreeComputer = {
    id: "local", label: localComputerLabel(platform), kind: "local", connection: "connected", meta: "local",
    projects: here.length > 0 ? [{ id: "home", name: "Home", meta: "~", sessions: here }] : [],
  };
  const ssh = machines.map((machine): TreeComputer => {
    const sessions = live.filter((fact) => fact.id.startsWith(`${machine.name}/`)).map(toSession);
    return {
      id: `ssh:${machine.name}`, label: machine.name, kind: "ssh", connection: localMachineConnection(machine.state), meta: localMachineMeta(machine.state),
      projects: sessions.length > 0 ? [{ id: "home", name: "Home", meta: "~", sessions }] : [],
    };
  });
  return [local, ...ssh];
}

/** Local and SSH inventory for the grouped sidebar. The legacy Home bucket is not a project fact. */
export function localStudioSidebarComputers(
  computers: readonly TreeComputer[], factsById: ReadonlyMap<string, LocalTerminalFact>, nowMs: number,
): SidebarComputerSource[] {
  return computers.map((computer) => {
    const source = sidebarComputerFromTree(computer);
    const terminals = source.terminals.map((terminal) => {
      const fact = factsById.get(terminal.id);
      if (!fact) return { ...terminal, projectId: null };
      const updatedAt = fact.statusAt === null ? null : new Date(fact.statusAt).toJSON();
      const presenceFact = updatedAt === null && fact.statusAt !== null ? { ...fact, statusAt: null } : fact;
      const presence = presenceFromAgentStatus(localFactAgentStatus(presenceFact, { nowMs, observedAtMs: null }));
      const { space, tab, foreground } = fact;
      const tabName = nativeTerminalTabName(fact) ?? nativeAssignedTerminalName(fact);
      const foregroundAgent = localForegroundAgent(fact);
      const observedFolder = fact.currentFolder?.cwd ?? (computer.kind === "ssh" ? fact.folder : undefined) ?? fact.launch?.cwd;
      const agentFolderLabel = observedFolder ? terminalDisplayName({ cwd: observedFolder, paneId: "" }) : undefined;
      return {
        ...terminal,
        title: nativeTerminalDisplayName(fact.id, fact),
        projectId: null,
        agent: foregroundAgent === undefined ? presence.agent ?? fact.agent : foregroundAgent,
        process: foreground === null ? undefined : foreground?.name ?? presence.program?.name ?? fact.program,
        foregroundAgent,
        status: presence.status,
        ...(updatedAt ? { updatedAt } : {}),
        meta: presence.status === "needs-you" ? "Needs you" : presence.status === "failed" ? "Failed" : undefined,
        lastReplyAt: presence.lastReplyAt,
        parentTerminalId: fact.parent,
        // Herdr's "folder · topic": the title the running agent sets, when herdr-core sends no session title.
        agentSessionTitle: fact.agentSessionTitle ?? (foregroundAgent ? agentTopicFromTerminalTitle(fact.title, fact.id) : undefined),
        agentFolderLabel,
        currentAction: fact.currentAction,
        createdAtMs: fact.createdAtMs,
        workspaceTab: space || tab || tabName ? {
          workspaceId: space?.id,
          workspaceName: space?.name,
          tabId: tab?.id,
          tabName,
        } : undefined,
      };
    });
    return { ...source, projects: [], terminals };
  });
}
