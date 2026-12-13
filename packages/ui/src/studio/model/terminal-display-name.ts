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

const AGENT_PROGRAM_TITLES = /^(claude( code)?|codex|openai codex|opencode|pi|antigravity|agy|gemini|hermes|zsh|bash|fish|sh)$/i;

/**
 * Hamed 2026-12-13: Herdr names an agent "folder · topic", taking the topic from the terminal title the agent sets
 * (Claude Code writes its conversation summary there). Use that title as the topic once spinner glyphs are dropped,
 * unless it is a shell prompt ("user@host:~"), a bare program name, the pane address, or a path.
 */
export function agentTopicFromTerminalTitle(title: string | null | undefined, address?: string): string | undefined {
  if (/^\s*[~/]/.test(title ?? "")) return undefined;
  const cleaned = title?.replace(/^[^\p{L}\p{N}]+/u, "").trim().slice(0, 120);
  if (!cleaned) return undefined;
  if (AGENT_PROGRAM_TITLES.test(cleaned) || /^[^\s@]+@[^\s:]+:/.test(cleaned)) return undefined;
  if (address && (cleaned === address || cleaned === address.split("/").at(-1))) return undefined;
  return terminalDisplayLabel(cleaned);
}
