import { z } from "zod/v4";
import { appOsFailure, type AppOsCallReply, type AppOsOutput } from "@matrix-os/contracts/app-os";
import type { PlatformDB } from "../db.js";
import { mapUserMachine } from "../database/user-machine-records.js";
import { readBoundedHostJson } from "../speech/host-readiness.js";
import { runtimeHostChannel, type RuntimeHostChannelOptions } from "../substrates/runtime-host-channel.js";
import { createBoundedRateLimiter } from "../request-admission.js";

const version = z.string().regex(/^[A-Za-z0-9._+-]{1,128}$/).refine(v => v !== "unknown");
const channel = z.enum(["dev", "canary", "beta", "stable"]);
const infoSchema = z.object({
  runtime: z.object({ handle: z.string(), runtimeSlot: z.string(), machineId: z.string() }),
  release: z.object({ version: z.unknown().optional() }).nullish(), installedVersion: z.unknown().optional(),
  runningVersion: z.unknown().optional(), updateChannel: z.unknown().optional(),
});

export function createComputerHealthReader(db: PlatformDB, transport: RuntimeHostChannelOptions) {
  const limit = createBoundedRateLimiter(30);
  return async (owner: string, runtimeSlot: string, slots: readonly string[] | null): Promise<AppOsCallReply> => {
    if (slots && !slots.includes(runtimeSlot)) return appOsFailure("not_found");
    if (!limit.check(owner)) return appOsFailure("busy");
    await db.ready;
    const row = await db.executor.selectFrom("user_machines").selectAll()
      .select(eb => eb.selectFrom("owned_machine_links").select("last_heartbeat_at")
        .whereRef("owned_machine_links.machine_id", "=", "user_machines.machine_id")
        .where("owned_machine_links.revoked_at", "is", null).as("heartbeat_at"))
      .where("clerk_user_id", "=", owner).where("runtime_slot", "=", runtimeSlot).where("deleted_at", "is", null)
      .where("provisioning_class", "in", ["customer", "preview", "private-preview", "owned"]).executeTakeFirst();
    if (!row) return appOsFailure("not_found");
    const machine = mapUserMachine(row);
    const result: AppOsOutput<"computers.health"> = {
      runtimeSlot, heartbeatAgeMs: row.heartbeat_at ? Math.max(0, Date.now() - new Date(row.heartbeat_at).getTime()) : null,
      runningVersion: null, installedVersion: null, versionDrift: null, updateChannel: null,
    };
    if (machine.status !== "running" || !transport.platformSecret) return { ok: true, result };
    try {
      const send = runtimeHostChannel(transport, machine);
      if (!send) return { ok: true, result };
      const answer = await send({ path: "/api/system/info", method: "GET", timeoutMs: 2500 });
      if (answer.asleep) return { ok: true, result };
      const info = infoSchema.safeParse(await readBoundedHostJson(answer.response, 64 * 1024));
      if (info.success && info.data.runtime.machineId === machine.machineId
        && info.data.runtime.handle === machine.handle && info.data.runtime.runtimeSlot === runtimeSlot) {
        result.updateChannel = channel.safeParse(info.data.updateChannel).data ?? null;
        result.runningVersion = version.safeParse(info.data.runningVersion).data ?? null;
        result.installedVersion = version.safeParse(info.data.release?.version).data ?? version.safeParse(info.data.installedVersion).data ?? null;
        if (result.runningVersion && result.installedVersion) result.versionDrift = result.runningVersion !== result.installedVersion;
      }
    } catch (error) {
      console.warn("[computer-health] runtime observation unavailable", error instanceof Error ? error.name : "unknown");
    }
    return { ok: true, result };
  };
}
