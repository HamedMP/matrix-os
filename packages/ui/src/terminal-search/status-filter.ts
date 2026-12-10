import type { TerminalAgentStatusKind } from "@matrix-os/contracts/terminal-agent-status";
import type { TerminalDirectoryStatus } from "@matrix-os/contracts/terminal-search";

export const TERMINAL_GOTO_FILTERS = [
  { value: "all", label: "All", key: "a" },
  { value: "needs-you", label: "Needs you", key: "b" },
  { value: "working", label: "Working", key: "w" },
  { value: "idle", label: "Idle", key: "i" },
  { value: "done", label: "Done", key: "d" },
] as const;

export type TerminalGotoFilter = (typeof TERMINAL_GOTO_FILTERS)[number]["value"];

const DIRECTORY_STATES: Record<TerminalDirectoryStatus, TerminalAgentStatusKind | null> = {
  running: null,
  idle: "idle",
  working: "working",
  blocked: "needs-you",
  done: "done",
  error: "failed",
  exited: null,
};

/** Use live resolved status for this computer and terminal when available. */
export function terminalGotoStatus({ live, directory }: {
  live?: TerminalAgentStatusKind | null;
  directory?: TerminalDirectoryStatus;
}): TerminalAgentStatusKind | null {
  if (directory === "exited") return null;
  return live ?? (directory === undefined ? null : DIRECTORY_STATES[directory]);
}

export function matchesTerminalGotoFilter(
  filter: TerminalGotoFilter,
  status: TerminalAgentStatusKind | null,
): boolean {
  return filter === "all" || filter === status || (filter === "needs-you" && status === "failed");
}
