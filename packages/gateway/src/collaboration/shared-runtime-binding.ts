import { z } from "zod/v4";
import type { ChatOwner } from "../chat/records.js";

export const SharedRuntimeIdentitySchema = z.strictObject({
  runtimeHandle: z.string().regex(/^runtime_[a-f0-9]{32}$/),
  executionGeneration: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
});

export type SharedRuntimeIdentity = z.infer<typeof SharedRuntimeIdentitySchema>;

export interface SharedRuntimeBinding {
  ownerType: ChatOwner["type"];
  ownerId: string;
  scopeHandle: string;
  chatId: string;
  runId: string;
}

// swarm-stub: hosted scope-runtime Stop proof from t1j0 (ENG-767).
export interface SharedRuntimeStopClient {
  stopBoundRuntime(input: { binding: SharedRuntimeBinding; known?: SharedRuntimeIdentity }):
    Promise<SharedRuntimeIdentity & { state: "stopped" }>;
}

export function sharedChatScopeHandle(scopeId: string): string {
  const handle = `scope_${scopeId.replaceAll("-", "")}`;
  if (!/^scope_[a-f0-9]{32}$/.test(handle)) throw new Error("Invalid collaboration scope handle");
  return handle;
}

const StoppedRuntimeSchema = SharedRuntimeIdentitySchema.extend({ state: z.literal("stopped") });

export async function assertSharedRuntimeStopped(
  client: SharedRuntimeStopClient, binding: SharedRuntimeBinding, known?: SharedRuntimeIdentity,
): Promise<void> {
  const stopped = StoppedRuntimeSchema.parse(await client.stopBoundRuntime({ binding, ...(known ? { known } : {}) }));
  if (known && (stopped.runtimeHandle !== known.runtimeHandle || stopped.executionGeneration !== known.executionGeneration)) {
    throw new Error("Shared runtime stop identity changed");
  }
}
