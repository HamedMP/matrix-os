import { toast } from "sonner";
import { CanonicalChatIdSchema, MatrixComputerRuntimeSlotSchema, TerminalRefSchema } from "@matrix-os/contracts";
import type { InboxTarget } from "@matrix-os/contracts/agents-orchestration";
import { useConnection } from "../../stores/connection";
import { openTerminalSession } from "../mission-control/navigation-roots";

// The current-computer placeholders some adapters still send.
const CURRENT = new Set(["this", "current"]);

/**
 * Opens an Agents row's terminal on the row's computer (D63). `computerId` is the row's inventory `runtimeSlot`.
 * Another computer: switch the runtime (which flushes notes and drops the old computer's caches), verify the
 * switch and its API, then hand the workspace/tab to the current-runtime consumer. The row belongs to the owner
 * signed in when it was clicked: if the account changes at any point during the switch (another user, or a
 * sign-out and back), nothing opens. A failed or unverified switch leaves the current computer as it was.
 */
export async function openAgentTerminal(
  target: Extract<InboxTarget, { workspaceId: string; tabId: string }>,
  computerId: string | undefined,
  open: (sessionName: string) => void = openTerminalSession,
  signal?: AbortSignal,
): Promise<void> {
  const ref = TerminalRefSchema.safeParse({ workspaceId: target.workspaceId, tabId: target.tabId });
  if (!ref.success) {
    toast.error("Couldn't open that terminal.");
    return;
  }
  const sessionName = `${ref.data.workspaceId}:${ref.data.tabId}`;
  return onAgentComputer(computerId, "terminal", () => open(sessionName), signal);
}

export function openAgentChat(id: string, computerId: string, open: (chatId: string) => void): Promise<void> {
  if (!CanonicalChatIdSchema.safeParse(id).success || !MatrixComputerRuntimeSlotSchema.safeParse(computerId).success) {
    toast.error("Couldn't open that chat.");
    return Promise.resolve();
  }
  return onAgentComputer(computerId, "chat", () => open(id));
}

async function onAgentComputer(computerId: string | undefined, kind: "chat" | "terminal", open: () => void, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  const before = useConnection.getState();
  if (before.status !== "signed-in" || !before.userId) {
    toast.error(`Couldn't open that ${kind}.`);
    return;
  }
  const current = before.runtimeSlot ?? "primary";
  if (!computerId || CURRENT.has(computerId) || computerId === current) {
    open();
    return;
  }
  if (!MatrixComputerRuntimeSlotSchema.safeParse(computerId).success) {
    toast.error(`Couldn't open that ${kind}.`);
    return;
  }
  const owner = { platformHost: before.platformHost, userId: before.userId };
  let ownerChanged = false;
  const unsubscribe = useConnection.subscribe((state) => {
    if (state.status === "signed-out" || (state.userId !== null && state.userId !== owner.userId) || state.platformHost !== owner.platformHost) ownerChanged = true;
  });
  try {
    if (signal) await useConnection.getState().selectRuntime(computerId, signal);
    else await useConnection.getState().selectRuntime(computerId);
  } catch (error: unknown) {
    if (signal?.aborted) return;
    console.warn("[agents] computer switch failed:", error instanceof Error ? error.name : "UnknownError");
    toast.error("Couldn't switch to that computer.");
    return;
  } finally {
    unsubscribe();
  }
  if (signal?.aborted) return;
  const after = useConnection.getState();
  if (ownerChanged || after.status !== "signed-in" || after.userId !== owner.userId || after.platformHost !== owner.platformHost) {
    toast.error(`Couldn't open that ${kind}.`);
    return;
  }
  if (after.runtimeSlot !== computerId || !after.api) {
    toast.error("Couldn't switch to that computer.");
    return;
  }
  open();
}
