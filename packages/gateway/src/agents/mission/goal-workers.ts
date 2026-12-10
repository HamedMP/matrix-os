import { sql, type Kysely, type QueryExecutorProvider } from "kysely";
import { MissionGoalWorkersQuerySchema, type MissionGoalWorkersQuery, type MissionGoalWorkersReply } from "@matrix-os/contracts/mission-goal-workers";
import type { FleetComputer, GoalDetail } from "@matrix-os/contracts/agents-mission";
import type { FleetSource } from "./board-service.js";
import type { MissionDatabase } from "./database.js";

export type WorkerComputer = { id: string; name: string };
type GoalChild = GoalDetail["children"][number];

/** The node table belongs to this gateway. A shared computer handle cannot grant access to another slot. */
export function localWorkerComputer(fleet: FleetSource, computers: readonly FleetComputer[], slotIds: boolean): WorkerComputer | undefined {
  const local = fleet.local;
  if (!local) return undefined;
  const computer = computers.find(row => row.computerId === (slotIds ? local.runtimeSlot : local.computerId));
  return computer && { id: local.computerId, name: computer.name };
}

function visibleWorker(ownerId: string, computer: Pick<WorkerComputer, "id">) {
  return sql`n.owner_id = ${ownerId}
    AND (n.computer_id = ${computer.id} OR (${computer.id} = 'local' AND n.computer_id IS NULL))
    AND n.archived_at IS NULL AND n.deleted_at IS NULL AND n.state <> 'removed'`;
}

/** Aggregate once across the owner's local workers, including workers beyond the 50-row drawer. */
export function goalWorkerCounts(ownerId: string, computer: WorkerComputer | undefined) {
  return sql<{ goal_key: string; worker_count: number }>`(
    SELECT n.labels->>'goal' AS goal_key, count(*)::int AS worker_count FROM agent_nodes n
    WHERE ${computer ? visibleWorker(ownerId, computer) : sql`false`} AND n.labels ? 'goal'
    GROUP BY n.labels->>'goal')`;
}

/** Imported goals carry their original aggregate. New Board plans count the observed spawns. */
export const goalWorkerCount = sql<number>`CASE WHEN mission_goals.create_plan IS NULL THEN mission_goals.agent_count
  ELSE COALESCE(workers.worker_count, 0) END`;

async function selectWorkerDetails(db: QueryExecutorProvider, ownerId: string, goalId: string, computer: Pick<WorkerComputer, "id">) {
  const result = await sql<{
    id: string; label: string; harness: string; state: GoalChild["state"]; placement: string; total: number; last_progress_at: Date;
  }>`SELECT n.id, COALESCE(n.display_name, n.name) AS label, COALESCE(n.harness, 'shell') AS harness,
      CASE WHEN n.state = 'failed' OR n.agent_status = 'error' OR (n.state = 'finished' AND n.exit_code <> 0) THEN 'failed'
        WHEN n.state = 'finished' OR n.agent_status = 'done' THEN 'done'
        WHEN n.agent_status = 'blocked' THEN 'blocked' ELSE 'working' END AS state,
      n.placement, n.last_progress_at, (count(*) OVER ())::int AS total
    FROM agent_nodes n WHERE ${visibleWorker(ownerId, computer)} AND n.labels->>'goal' = ${goalId}
    ORDER BY n.last_progress_at DESC, n.id LIMIT 50`.execute(db);
  return {
    children: result.rows.map(row => ({
      nodeId: row.id, label: row.label, harness: row.harness, state: row.state, placement: row.placement,
      lastProgressAt: new Date(row.last_progress_at).toISOString(),
    })),
    count: result.rows[0]?.total ?? 0,
  };
}

export async function readGoalWorkers(db: Kysely<MissionDatabase>, ownerId: string, goalId: string, computer: WorkerComputer | undefined) {
  if (!computer) return { children: [], count: 0, observedAt: null };
  const result = await selectWorkerDetails(db, ownerId, goalId, computer);
  return {
    children: result.children.map(({ lastProgressAt: _at, ...worker }) => ({ ...worker, computerName: computer.name, lastLine: null })),
    count: result.count, observedAt: result.children[0]?.lastProgressAt ?? null,
  };
}

/** Internal target. WS-2 verifies the original grant and exact selector before calling this reader. */
export function createGoalWorkerTarget(db: QueryExecutorProvider, local: { ownerId: string; computerId: string | null; runtimeSlot: string }) {
  return async (ownerId: string, input: MissionGoalWorkersQuery, signal: AbortSignal): Promise<MissionGoalWorkersReply> => {
    const selector = MissionGoalWorkersQuerySchema.safeParse(input);
    if (!selector.success || ownerId !== local.ownerId || selector.data.runtimeSlot !== local.runtimeSlot) return { status: "denied" };
    const query = selector.data;
    const computer = { id: local.computerId ?? "local" };
    signal.throwIfAborted();
    if (query.operation === "agents.goals.get") {
      const result = await selectWorkerDetails(db, ownerId, query.goalId, computer);
      signal.throwIfAborted();
      return { status: "ok", operation: query.operation, goalId: query.goalId, ...result };
    }
    const { rows } = await sql<{ goal_id: string; count: number }>`SELECT n.labels->>'goal' AS goal_id, count(*)::int AS count
      FROM agent_nodes n WHERE ${visibleWorker(ownerId, computer)} AND n.labels->>'goal' IN (${sql.join(query.goalIds)})
      GROUP BY n.labels->>'goal'`.execute(db);
    signal.throwIfAborted();
    const counts = new Map(rows.map(row => [row.goal_id, row.count]));
    return { status: "ok", operation: query.operation, counts: query.goalIds.map(goalId => ({ goalId, count: counts.get(goalId) ?? 0 })) };
  };
}
