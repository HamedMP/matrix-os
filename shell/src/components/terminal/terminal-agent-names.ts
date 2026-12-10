import type { ShellSessionSummary } from "./terminal-session-state";

const TERMINAL_AGENT_NAMES: Record<NonNullable<ShellSessionSummary["agent"]>, string> = {
  claude: "Claude", codex: "Codex", hermes: "Hermes", opencode: "OpenCode", pi: "Pi", antigravity: "Antigravity",
};

export function formatTerminalAgentName(agent: NonNullable<ShellSessionSummary["agent"]>): string {
  return TERMINAL_AGENT_NAMES[agent];
}

export function formatAgentStrength(strength: string): string {
  if (strength.toLowerCase() === "xhigh") return "XHigh";
  return `${strength.charAt(0).toUpperCase()}${strength.slice(1).toLowerCase()}`;
}
