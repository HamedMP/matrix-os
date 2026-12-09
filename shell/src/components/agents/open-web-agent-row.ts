import { toast } from "sonner";
import { currentDocumentSlot, openWebAgentTerminal } from "@/lib/agent-terminal-open";
import { getShellMatrixClient } from "@/lib/matrix-client";

/**
 * D63: opens an Agents row's or toast's terminal on its own computer (`computerId` is the inventory slot).
 * Another computer is a navigation to its authorized gateway path, never this document's open event.
 */
export function openWebAgentRow(target: { workspaceId: string; tabId: string }, computerId: string): void {
  void openWebAgentTerminal(target, computerId, {
    computers: getShellMatrixClient().computers,
    navigate: (url) => window.location.assign(url),
    currentSlot: currentDocumentSlot(),
    onError: () => toast.error("Couldn't open that terminal."),
  });
}
