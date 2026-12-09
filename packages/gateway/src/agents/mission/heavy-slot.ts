import { sql, type Kysely, type Transaction } from "kysely";
import type { HeavySlotInput, HeavySlotResult } from "@matrix-os/contracts/agents-mission";
import { AgentsError } from "../errors.js";
import type { MissionDatabase } from "./database.js";

export const HEAVY_SLOT_HOLD_MS = 10 * 60_000;

/** MC-6 admissions (including Start anyway) share this lock and count. */
export async function lockHeavyCapacity(trx: Transaction<MissionDatabase>, ownerId: string, computerId: string, now: Date) {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`mission_heavy:${ownerId}:${computerId}`}))`.execute(trx);
  return { occupied: occupiedSlots(trx, ownerId, computerId, now) };
}

function occupiedSlots(trx: Transaction<MissionDatabase>, ownerId: string, computerId: string, at: Date) {
  return trx.selectFrom("mission_heavy_jobs").select(sql<number>`count(*)::int`.as("n"))
    .where("owner_id", "=", ownerId).where("computer_id", "=", computerId)
    .where("state", "in", ["admitted", "started_anyway"]).where("started_at", ">", new Date(at.getTime() - HEAVY_SLOT_HOLD_MS));
}

export function createHeavySlot(db: Kysely<MissionDatabase>, now: () => Date, slots: number) {
  return async (ownerId: string, computerId: string, input: HeavySlotInput): Promise<HeavySlotResult> => {
    const id = `slot-${input.requestId}`;
    return db.transaction().execute(async (trx) => {
      const { occupied } = await lockHeavyCapacity(trx, ownerId, computerId, now());
      const at = now();
      const result = (state: HeavySlotResult["state"], started?: Date) => ({
        state, requestId: input.requestId, expiresAt: started ? new Date(started.getTime() + HEAVY_SLOT_HOLD_MS).toISOString() : null,
      });
      const job = await trx.selectFrom("mission_heavy_jobs").select(["state", "started_at", "label", "computer_id"])
        .where("owner_id", "=", ownerId).where("id", "=", id).executeTakeFirst();
      if (!job) {
        if (input.action !== "acquire") throw new AgentsError("not_found");
        if (!input.label) throw new AgentsError("invalid_request");
        const inserted = await sql`
          INSERT INTO mission_heavy_jobs (owner_id, computer_id, id, label, state, kind, queued_at, started_at)
          SELECT ${ownerId}, ${computerId}, ${id}, ${input.label}, 'admitted', 'command', ${at}, ${at}
          WHERE (${occupied}) < ${slots}
          RETURNING id
        `.execute(trx);
        return inserted.rows.length ? result("admitted", at) : result("busy");
      }
      if (job.computer_id !== computerId || (input.action === "acquire" && job.label !== input.label)) throw new AgentsError("conflict");
      if (job.state === "released") return result("released");
      const started = job.started_at && new Date(job.started_at);
      if (!started || started.getTime() + HEAVY_SLOT_HOLD_MS <= at.getTime()) return result("expired");
      if (input.action === "acquire") return result("admitted", started);
      const release = input.action === "release";
      await trx.updateTable("mission_heavy_jobs").set(release ? { state: "released" } : { started_at: at })
        .where("owner_id", "=", ownerId).where("id", "=", id).where("state", "=", "admitted").executeTakeFirstOrThrow();
      return release ? result("released") : result("admitted", at);
    });
  };
}
