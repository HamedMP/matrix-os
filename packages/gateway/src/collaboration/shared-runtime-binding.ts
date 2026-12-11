import { z } from "zod/v4";
import {
  ScopeRuntimeIdentitySchema,
  type ScopeRuntimeIdentity, type ScopeRuntimeLaunchBinding,
} from "@matrix-os/scope-runtime";
import type { createScopeRuntimeClient } from "./scope-runtime-client.js";

export { ScopeRuntimeIdentitySchema as SharedRuntimeIdentitySchema };
export type { ScopeRuntimeIdentity as SharedRuntimeIdentity, ScopeRuntimeLaunchBinding as SharedRuntimeBinding };
export type SharedRuntimeStopClient = Pick<ReturnType<typeof createScopeRuntimeClient>, "stopBoundRuntime">;

export function sharedChatScopeHandle(scopeId: string): string {
  const handle = `scope_${scopeId.replaceAll("-", "")}`;
  if (!/^scope_[a-f0-9]{32}$/.test(handle)) throw new Error("Invalid collaboration scope handle");
  return handle;
}

const StoppedRuntimeSchema = ScopeRuntimeIdentitySchema.extend({ state: z.literal("stopped") });

export async function assertSharedRuntimeStopped(
  client: SharedRuntimeStopClient, binding: ScopeRuntimeLaunchBinding, known?: ScopeRuntimeIdentity,
): Promise<void> {
  const stopped = StoppedRuntimeSchema.parse(await client.stopBoundRuntime({ binding, ...(known ? { known } : {}) }));
  if (known && (stopped.runtimeHandle !== known.runtimeHandle || stopped.executionGeneration !== known.executionGeneration)) {
    throw new Error("Shared runtime stop identity changed");
  }
}
