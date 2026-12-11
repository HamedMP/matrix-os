export interface TerminalDisplayNameFacts {
  tabName?: string | null;
  agentSessionTitle?: string | null;
  cwd?: string | null;
  /** Exact pane address or canonical terminal ID, supplied by the host. */
  paneId: string;
}

export function terminalDisplayLabel(value?: string | null): string | undefined {
  const label = value?.trim();
  return label && label.toLowerCase() !== "terminal" ? label : undefined;
}

function terminalFolderName(cwd?: string | null): string | undefined {
  if (cwd === "" || cwd === "~" || cwd === "~/") return "Home";
  return terminalDisplayLabel(cwd?.split(/[/\\]/).filter(Boolean).at(-1));
}

/** Accepts saved/native names and verified provider facts. */
export function terminalDisplayName({ tabName, agentSessionTitle, cwd, paneId }: TerminalDisplayNameFacts): string {
  return terminalDisplayLabel(tabName) ?? terminalDisplayLabel(agentSessionTitle) ?? terminalFolderName(cwd) ?? paneId;
}
