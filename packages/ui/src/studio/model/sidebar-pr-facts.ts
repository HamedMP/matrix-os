import type { StudioPrFactView } from "../../source-control/pr-facts.js";
import type { SidebarComputerSource, SidebarSources, SidebarTerminalSource } from "./sidebar-model.js";
import type { SidebarPrFact } from "./sidebar-shelves.js";

/**
 * Inbox per-row actions, item 3 (fid-files-office `useStudioPrFacts`): which folders a computer asks about, and how the
 * answers become the sidebar sources' `pr` facts (Review shelf, Open PR, merged auto-settle). Pure.
 *
 * Ask for each terminal's live folder or its recorded launch folder. Home ("") and a project's default checkout
 * cannot identify the repo and worktree a terminal is actually using.
 */

/** The hook's per-call cap (useStudioPrFacts answers more folders with no PR). */
export const SIDEBAR_PR_FOLDERS_MAX = 256;

export type SidebarPrFactInput = StudioPrFactView;
export type SidebarGitProvenance = Pick<SidebarPrFactInput, "branch" | "checkout">;

const terminalFolder = (terminal: SidebarTerminalSource): string | null => terminal.currentFolder ?? terminal.cwd ?? null;

/** The folders `computer` asks about, deduplicated and sorted (stable for memoized hook calls), capped. */
export function sidebarPrFolders(computer: SidebarComputerSource | null | undefined): string[] {
  if (!computer) return [];
  const folders = new Set<string>();
  for (const terminal of computer.terminals) {
    const folder = terminalFolder(terminal);
    if (folder) folders.add(folder);
  }
  return [...folders].sort().slice(0, SIDEBAR_PR_FOLDERS_MAX);
}

/**
 * Join the exact checkout to its terminal and the agent bound to that incarnation. A Chat's project association
 * does not resolve its execution root, so a Chat keeps its own producer's facts.
 */
export function withSidebarPrFacts(sources: SidebarSources, computerId: string, facts: ReadonlyMap<string, SidebarPrFactInput | null>): SidebarSources {
  if (facts.size === 0) return sources;
  const computer = sources.computers.find((entry) => entry.id === computerId);
  if (!computer) return sources;
  const terminalFacts = new Map<string, {
    incarnation: string;
    git: SidebarGitProvenance | null;
    pr: SidebarPrFact | null;
  }>();
  const terminals = computer.terminals.map((terminal) => {
    const folder = terminalFolder(terminal);
    if (!folder || !facts.has(folder)) return terminal;
    const fact = facts.get(folder);
    const git = fact ? { branch: fact.branch, checkout: fact.checkout } : null;
    const pr = fact?.pr ? { state: fact.pr.state, url: fact.pr.url } : null;
    if (terminal.incarnation) terminalFacts.set(terminal.id, { incarnation: terminal.incarnation, git, pr });
    return { ...terminal, git, pr };
  });
  const agents = sources.agents?.map((agent) => {
    if (agent.computerId !== computerId || !agent.terminalId || !agent.incarnation) return agent;
    const terminal = terminalFacts.get(agent.terminalId);
    if (terminal?.incarnation !== agent.incarnation) return agent;
    return { ...agent, git: terminal.git, pr: terminal.pr };
  });
  return {
    ...sources,
    computers: sources.computers.map((entry) => (entry === computer ? { ...computer, terminals } : entry)),
    ...(agents ? { agents } : {}),
  };
}
