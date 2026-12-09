import { z } from "zod/v4";
import { FundedAiIdentitySchema, type FundedAiIdentity } from "@matrix-os/contracts";
import { isManagedPiBinding, type BotRuntimeRegistry, type PiInferenceIdentity } from "../bots/runtime-registry.js";

const ref = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/);
const driverSchema = FundedAiIdentitySchema.extend({
  goalId: ref, driverEpoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  chatId: ref, runId: ref, runtimeHandle: ref, executionGeneration: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
}).strict();
export type CurrentOrchestratorDriver = z.infer<typeof driverSchema>;
export type OrchestratorTurn = CurrentOrchestratorDriver & { turnId: string };
/** Read the currently elected, unpaused built-in driver from the Mission owner store. */
export type ReadOrchestratorDriver = (identity: FundedAiIdentity, run: PiInferenceIdentity) => Promise<CurrentOrchestratorDriver | null>;

/** Gateway-side binding only. Platform credential issuance still requires independent authority. */
export async function resolveOrchestratorTurn(
  registry: Pick<BotRuntimeRegistry, "lookupRun" | "inferenceSignal">,
  identity: FundedAiIdentity, run: PiInferenceIdentity, turnId: string,
  readCurrentDriver: ReadOrchestratorDriver,
): Promise<OrchestratorTurn | null> {
  const live = registry.lookupRun(run);
  if (!live || !isManagedPiBinding(live) || live.accessSourceId !== "matrix_included" || live.group
      || live.ownerId !== identity.ownerId || live.ownerId !== run.ownerId || live.chatId !== run.chatId || !ref.safeParse(turnId).success) return null;
  const lifetime = registry.inferenceSignal(run);
  if (!lifetime || lifetime.aborted) return null;
  const parsed = driverSchema.safeParse(await readCurrentDriver(identity, {
    ownerId: live.ownerId, runtimeHandle: live.runtimeHandle, executionGeneration: live.executionGeneration,
    runId: live.runId, chatId: live.chatId,
  }));
  if (!parsed.success || lifetime.aborted || registry.inferenceSignal(run) !== lifetime) return null;
  const driver = parsed.data;
  if (driver.ownerId !== identity.ownerId || driver.machineId !== identity.machineId || driver.runtimeSlot !== identity.runtimeSlot
      || driver.chatId !== live.chatId || driver.runId !== live.runId || driver.runtimeHandle !== live.runtimeHandle
      || driver.executionGeneration !== live.executionGeneration) return null;
  return { ...driver, turnId };
}
