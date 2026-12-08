import { toast } from "sonner";
import type { InboxTarget } from "@matrix-os/contracts/agents-orchestration";
import { useConnection } from "../../stores/connection";
import { openTerminalSession } from "../mission-control/navigation-roots";

// Inventory runtime slots ("primary", "preview-1"); anything else is not a computer to switch to.
const RUNTIME_SLOT = /^[a-z0-9][a-z0-9_-]{0,79}$/;
// The current-computer placeholders some adapters still send.
const CURRENT = new Set(["this", "current"]);

/**
 * Opens an Agents row's terminal on the row's computer (D63). `computerId` is the row's inventory `runtimeSlot`.
 * Another computer: switch the runtime (which flushes notes and drops the old computer's caches), verify the
 * switch and its API, then hand the workspace/tab to the current-runtime consumer. A failed or unverified switch
 * leaves the current computer as it was and says so; it never opens the other computer's ids here.
 */
export async function openAgentTerminal(target: Extract<InboxTarget, { workspaceId: string; tabId: string }>, computerId: string | undefined): Promise<void> {
  const sessionName = `${target.workspaceId}:${target.tabId}`;
  const current = useConnection.getState().runtimeSlot ?? "primary";
  if (!computerId || CURRENT.has(computerId) || computerId === current) {
    openTerminalSession(sessionName);
    return;
  }
  if (!RUNTIME_SLOT.test(computerId)) {
    toast.error("Couldn't open that terminal.");
    return;
  }
  try {
    await useConnection.getState().selectRuntime(computerId);
  } catch (error: unknown) {
    console.warn("[agents] computer switch failed:", error instanceof Error ? error.name : "UnknownError");
    toast.error("Couldn't switch to that computer.");
    return;
  }
  const { runtimeSlot, api } = useConnection.getState();
  if (runtimeSlot !== computerId || !api) {
    toast.error("Couldn't switch to that computer.");
    return;
  }
  openTerminalSession(sessionName);
}
