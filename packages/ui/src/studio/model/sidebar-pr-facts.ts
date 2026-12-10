import type { SidebarComputerSource, SidebarSources, SidebarTerminalSource } from "./sidebar-model.js";
import type { SidebarPrFact } from "./sidebar-shelves.js";

/**
 * Inbox per-row actions, item 3 (fid-files-office `useStudioPrFacts`): which folders a computer asks about, and how the
 * answers become the sidebar sources' `pr` facts (Review shelf, Open PR, merged auto-settle). Pure.
 *
 * Folders are home-relative as the sources carry them: each terminal's live folder (else its launch folder) and each
 * project root. Home ("") is never asked: a home that is a repo would put every terminal there on one PR.
 */

/** The hook's per-call cap (useStudioPrFacts answers more folders with no PR). */
export const SIDEBAR_PR_FOLDERS_MAX = 256;

/** A PR fact as the hook returns it (the contract's StudioPrFact plus the branch); only state and url are kept. */
export interface SidebarPrFactInput { state: SidebarPrFact["state"]; url: string }

const terminalFolder = (terminal: SidebarTerminalSource): string | null => terminal.currentFolder ?? terminal.cwd ?? null;

/** The folders `computer` asks about, deduplicated and sorted (stable for memoized hook calls), capped. */
export function sidebarPrFolders(computer: SidebarComputerSource | null | undefined): string[] {
  if (!computer) return [];
  const folders = new Set<string>();
  for (const terminal of computer.terminals) {
    const folder = terminalFolder(terminal);
    if (folder) folders.add(folder);
  }
  for (const project of computer.projects) if (project.folder) folders.add(project.folder);
  return [...folders].sort().slice(0, SIDEBAR_PR_FOLDERS_MAX);
}

/**
 * The sources with `computerId`'s answers placed: a terminal takes its folder's PR, else its project root's; an agent
 * takes its terminal's; a chat its project's. A source's own `pr` wins, and a folder the map has no answer for leaves
 * the item as it was (null means "asked, no PR").
 */
export function withSidebarPrFacts(sources: SidebarSources, computerId: string, facts: ReadonlyMap<string, SidebarPrFactInput | null>): SidebarSources {
  if (facts.size === 0) return sources;
  const computer = sources.computers.find((entry) => entry.id === computerId);
  if (!computer) return sources;
  const projectFolder = new Map(computer.projects.map((project) => [project.id, project.folder ?? null]));
  // The first asked folder with a PR; null when the folders were asked and none has one; undefined when none was asked.
  const lookup = (...folders: (string | null | undefined)[]): SidebarPrFact | null | undefined => {
    const asked = folders.filter((folder): folder is string => Boolean(folder) && facts.has(folder!));
    for (const folder of asked) {
      const fact = facts.get(folder);
      if (fact) return { state: fact.state, url: fact.url };
    }
    return asked.length > 0 ? null : undefined;
  };
  const terminalPr = new Map<string, SidebarPrFact | null>();
  const terminals = computer.terminals.map((terminal) => {
    if (terminal.pr !== undefined) return terminal;
    const pr = lookup(terminalFolder(terminal), terminal.projectId ? projectFolder.get(terminal.projectId) : null);
    if (pr === undefined) return terminal;
    terminalPr.set(terminal.id, pr);
    return { ...terminal, pr };
  });
  const agents = sources.agents?.map((agent) => {
    const pr = agent.computerId === computerId && agent.pr === undefined && agent.terminalId ? terminalPr.get(agent.terminalId) : undefined;
    return pr === undefined ? agent : { ...agent, pr };
  });
  const chats = sources.chats?.map((chat) => {
    if (chat.computerId !== computerId || chat.pr !== undefined || !chat.projectId) return chat;
    const pr = lookup(projectFolder.get(chat.projectId));
    return pr === undefined ? chat : { ...chat, pr };
  });
  return {
    ...sources,
    computers: sources.computers.map((entry) => (entry === computer ? { ...computer, terminals } : entry)),
    ...(agents ? { agents } : {}),
    ...(chats ? { chats } : {}),
  };
}
