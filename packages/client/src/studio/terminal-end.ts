import type { TerminalRef } from "@matrix-os/contracts";

/** End only the exact terminal birth that was confirmed by the caller. */
export function guardedTerminalEndPath({ workspaceId, tabId }: TerminalRef, expectedIncarnation: string): string {
  return `/api/terminal/workspaces/${workspaceId}/tabs/${tabId}/end?expectedIncarnation=${expectedIncarnation}`;
}
