import type { ChatDefaultsWriteTarget, TerminalRef } from "@matrix-os/contracts";

const MAX_PENDING_TERMINAL_ENDS = 64;
const pendingTerminalEnds = new Set<string>();

/** Hold the scoped birth until its bounded End request settles. */
export function claimTerminalEnd(target: ChatDefaultsWriteTarget, terminal: TerminalRef & { incarnation: string }): (() => void) | null {
  const key = JSON.stringify([target.ownerId, target.machineId, target.runtimeSlot, terminal.workspaceId, terminal.tabId, terminal.incarnation]);
  if (pendingTerminalEnds.has(key) || pendingTerminalEnds.size >= MAX_PENDING_TERMINAL_ENDS) return null;
  pendingTerminalEnds.add(key);
  return () => { pendingTerminalEnds.delete(key); };
}
