import { sql, type Kysely } from "kysely";
import { FleetAccountSchema, type FleetAccount, type FleetComputer } from "@matrix-os/contracts/agents-mission";
import type { MissionDatabase } from "./database.js";
import { poolHarnessId } from "./pool-harness.js";
import type { FleetSource } from "./board-service.js";
import type { BoardPlacements } from "./placement-inventory.js";

/** WS-15 owner-bound pool and Provider V3 observation. Null means the inventory is unavailable. */
export type ReadMissionFleetAccounts = (ownerId: string, signal: AbortSignal) => Promise<FleetAccount[] | null>;

const accountsSchema = FleetAccountSchema.array().max(32);

export async function readFleetAccountInventory(read: ReadMissionFleetAccounts, ownerId: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    bounded.throwIfAborted();
    const rows = await read(ownerId, bounded);
    bounded.throwIfAborted();
    if (rows === null) return null;
    const valid = accountsSchema.safeParse(rows);
    if (!valid.success || new Set(valid.data.map(account => account.accountId)).size !== valid.data.length) return null;
    return valid.data;
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn("[agents] Fleet account inventory unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

export async function fleetAccountCounts(db: Kysely<MissionDatabase>, ownerId: string,
  local: FleetSource["local"], placements: BoardPlacements | undefined, computers: FleetComputer[], accounts: FleetAccount[],
): Promise<FleetAccount[]> {
  const unknown = accounts.filter(account => account.agentCount === null);
  const computer = computers[0];
  if (!unknown.length || !local || !Array.isArray(placements) || placements.length !== 1 || computers.length !== 1
    || computer?.computerId !== local.runtimeSlot || computer.state === "offline" || placements[0]?.availability !== "available") return accounts;

  const counts = await db.selectFrom("agent_nodes")
    .select(["pool_member_id", "harness", sql<number>`count(*)::int`.as("count")])
    .where("owner_id", "=", ownerId).where("deleted_at", "is", null).where("state", "in", ["starting", "live"])
    .where(eb => eb.or([eb("computer_id", "=", local.computerId),
      ...(local.computerId === "local" ? [eb("computer_id", "is", null)] : [])]))
    .where(eb => eb.or([eb("pool_member_id", "is", null), eb("pool_member_id", "in", unknown.map(account => account.accountId))]))
    .groupBy(["pool_member_id", "harness"]).execute();
  return accounts.map(account => {
    if (account.agentCount !== null) return account;
    const uncertain = counts.some(row => row.pool_member_id === null && (row.harness === null || poolHarnessId(row.harness) === poolHarnessId(account.harness)));
    if (uncertain) return account;
    const agentCount = counts.reduce((total, row) => total + (row.pool_member_id === account.accountId ? row.count : 0), 0);
    return { ...account, agentCount };
  });
}
