import { BoardProgramCreateRequestSchema, type BoardProgram, type BoardProgramCreateRequest } from "@matrix-os/contracts/agents-mission";
import { goalWorkerCount, goalWorkerCounts, type WorkerComputer } from "./goal-workers.js";
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { AgentsError } from "../errors.js";
import type { MissionDatabase } from "./database.js";

interface ProgramTotals {
  program_id: string;
  program_name: string;
  goals: number;
  agents: number;
  computers: number;
}

export async function listBoardPrograms(db: Kysely<MissionDatabase>, ownerId: string, computer: WorkerComputer | undefined, selectedId?: string) {
  // Count every target computer, but each goal and its agent count only once.
  const { rows } = await sql<ProgramTotals>`
    WITH totals AS (SELECT program_id, program_name, (count(*) FILTER (WHERE target.ordinal = 1))::int AS goals,
      (sum(${goalWorkerCount}) FILTER (WHERE target.ordinal = 1))::int AS agents, count(DISTINCT target.id)::int AS computers
    FROM mission_goals LEFT JOIN ${goalWorkerCounts(ownerId, computer)} AS workers ON workers.goal_key = mission_goals.id
    CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(create_plan->'computerIds', jsonb_build_array(computer_id)))
      WITH ORDINALITY AS target(id, ordinal)
    WHERE owner_id = ${ownerId} AND archived_at IS NULL
    GROUP BY program_id, program_name)
    SELECT * FROM (SELECT * FROM totals UNION ALL
      SELECT s.id::text, s.name, 0, 0, 0 FROM agent_spaces s
      WHERE s.owner_id = ${ownerId} AND s.board_request_id IS NOT NULL AND s.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM totals WHERE totals.program_id = s.id::text)
    ) AS programs ORDER BY (program_id = ${selectedId ?? null}) DESC, program_name, program_id LIMIT 50
  `.execute(db);
  return rows;
}

export async function createBoardProgram(db: Kysely<MissionDatabase>, ownerId: string, input: BoardProgramCreateRequest,
  runtimeSlot: string | undefined, at: Date): Promise<BoardProgram> {
  const request = BoardProgramCreateRequestSchema.safeParse(input);
  if (!request.success) throw new AgentsError("invalid_request");
  const { clientRequestId, name, specPath } = request.data;
  if (specPath && !runtimeSlot) throw new AgentsError("unavailable");
  const specComputerId = specPath ? runtimeSlot! : null;
  return db.transaction().execute(async trx => {
    await trx.insertInto("agent_spaces").values({
      id: randomUUID(), owner_id: ownerId, name, board_request_id: clientRequestId, board_spec_path: specPath ?? null,
      board_spec_computer_id: specComputerId, project_id: null, archived_at: null, revision: 1, created_at: at,
    }).onConflict(conflict => conflict.columns(["owner_id", "board_request_id"]).doNothing()).execute();
    const row = await trx.selectFrom("agent_spaces").select(["id", "name", "board_spec_path", "board_spec_computer_id", "archived_at"])
      .where("owner_id", "=", ownerId).where("board_request_id", "=", clientRequestId).forShare().executeTakeFirstOrThrow();
    if (row.archived_at || row.name !== name || row.board_spec_path !== (specPath ?? null) || row.board_spec_computer_id !== specComputerId)
      throw new AgentsError("conflict");
    return { id: row.id, name: row.name, specPath: row.board_spec_path, specComputerId: row.board_spec_computer_id };
  });
}

/** Named programs retain a spec reference. An explicit per-goal spec takes precedence. */
export async function programGoalSpec(db: Kysely<MissionDatabase>, ownerId: string, programId: string | undefined) {
  if (!programId) return {};
  const space = await db.selectFrom("agent_spaces").select(["board_spec_path", "board_spec_computer_id"])
    .where("owner_id", "=", ownerId).where(sql<boolean>`id::text = ${programId}`)
    .where("archived_at", "is", null).where("board_request_id", "is not", null).executeTakeFirst();
  return space?.board_spec_path && space.board_spec_computer_id
    ? { specPath: space.board_spec_path, specComputerId: space.board_spec_computer_id } : {};
}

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
