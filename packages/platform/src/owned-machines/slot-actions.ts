import { appOsFailure, type AppOsInput, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import type { PlatformDB } from "../db.js";
import { createBoundedRateLimiter } from "../request-admission.js";
import { OwnedNameConflict, revokeOwnedMachine, updateOwnedComputer, type OwnedRevocationHook } from "./repository.js";

export function createOwnedSlotActions(db: PlatformDB, hooks: readonly OwnedRevocationHook[], drain?: () => Promise<unknown>) {
  const limit = createBoundedRateLimiter(30);
  return async (owner: string, input: AppOsInput<"computers.update" | "computers.remove">): Promise<AppOsCallReply> => {
    if (!limit.check(owner)) return appOsFailure("busy");
    const { runtimeSlot } = input;
    await db.ready;
    const machine = await db.executor.selectFrom("user_machines").select("machine_id")
      .where("clerk_user_id", "=", owner).where("runtime_slot", "=", runtimeSlot)
      .where("substrate", "=", "owned").where("provisioning_class", "=", "owned").where("deleted_at", "is", null)
      .executeTakeFirst();
    if (!machine) return appOsFailure("not_found");
    const identity = { clerkUserId: owner, machineId: machine.machine_id };
    if ("label" in input) {
      const updated = await updateOwnedComputer(db, { ...identity, name: input.label });
      return updated ? { ok: true, result: { runtimeSlot, label: input.label } } : appOsFailure("not_found");
    }
    try {
      const removed = await revokeOwnedMachine(db, { ...identity, now: new Date(), hooks, confirmName: input.confirmName });
      if (!removed) return appOsFailure("not_found");
    } catch (error) {
      if (error instanceof OwnedNameConflict) return appOsFailure("conflict");
      throw error;
    }
    // The durable cleanup is already queued. A failed inline pass can be retried by the worker.
    await drain?.().catch((error: unknown) => console.warn("[owned-computers] tunnel cleanup deferred", error instanceof Error ? error.name : "unknown"));
    return { ok: true, result: { runtimeSlot, removed: true } };
  };
}
