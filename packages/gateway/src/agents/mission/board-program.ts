import { randomUUID } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { AgentsError } from "../errors.js";
import type { MissionDatabase } from "./database.js";

export async function resolveBoardProgram(trx: Transaction<MissionDatabase>, ownerId: string, programId: string | undefined, now: Date) {
  const spaces = trx.selectFrom("agent_spaces").where("owner_id", "=", ownerId);
  if (programId === undefined) {
    await trx.insertInto("agent_spaces").values({
      id: randomUUID(), owner_id: ownerId, board_default: true, name: "My goals",
      project_id: null, archived_at: null, revision: 1, created_at: now,
    }).onConflict(conflict => conflict.column("owner_id").where(sql<boolean>`board_default AND archived_at IS NULL`).doNothing()).execute();
    const space = await spaces.select(["id", "name"]).where("board_default", "=", true)
      .where("archived_at", "is", null).forShare().executeTakeFirst();
    if (!space) throw new AgentsError("conflict");
    return space;
  }
  const space = await spaces.select(["id", "name", "archived_at"]).where(sql<boolean>`id::text = ${programId}`).forShare().executeTakeFirst();
  if (space?.archived_at) throw new AgentsError("not_found");
  if (space) return space;
  // Imported Boards may identify a program by a legacy, non-UUID key.
  const legacy = await trx.selectFrom("mission_goals").select("program_name").where("owner_id", "=", ownerId)
    .where("program_id", "=", programId).where("archived_at", "is", null).forShare().executeTakeFirst();
  if (!legacy) throw new AgentsError("not_found");
  return { id: programId, name: legacy.program_name };
}
