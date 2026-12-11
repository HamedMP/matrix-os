import { useSyncExternalStore } from "react";
import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";
import { SpawnRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import type { InventoryAgentsSource } from "../studio/computers/agents-inventory-source.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import type { SharedAgentsInbox } from "./shared-inbox.js";

const FolderAgentTaskTargetSchema = z.strictObject({
  runtimeSlot: MatrixComputerRuntimeSlotSchema,
  folderPath: z.string().min(1).refine(isHomeRelativeFolderPath),
  projectId: SpawnRequestSchema.shape.projectId.unwrap(),
});
export type FolderAgentTaskTarget = z.infer<typeof FolderAgentTaskTargetSchema>;

/** Read the same slot binding again when the inventory rebuilds, including sign-out and computer switches. */
export function useFolderAgentTaskReady(inbox: SharedAgentsInbox, source: InventoryAgentsSource, runtimeSlot: string | null, enabled: boolean): boolean {
  return useSyncExternalStore(source.subscribe,
    () => enabled && runtimeSlot !== null && Boolean(inbox.store().clientFor(runtimeSlot)), () => false);
}

/** The folder host has already registered and checked the exact canonical root on the target runtime. */
export function queueFolderAgentTask(store: AgentsInboxStore, target: FolderAgentTaskTarget, openAgents: () => void): boolean {
  const parsed = FolderAgentTaskTargetSchema.safeParse(target);
  const commands = store.runningCommand;
  if (!parsed.success || !commands || !store.clientFor(parsed.data.runtimeSlot)) return false;
  const command = { kind: "folder-task" as const, target: parsed.data };
  commands.select(command);
  try {
    openAgents();
    return true;
  } catch (error: unknown) {
    if (commands.current() === command) commands.select(null);
    console.warn("[agents] folder task picker unavailable:", error instanceof Error ? error.name : "unknown_error");
    return false;
  }
}
