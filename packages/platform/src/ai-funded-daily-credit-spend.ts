import type { FundedAiIdentity } from "@matrix-os/contracts";
import { sql } from "kysely";
import type { PlatformDB } from "./db.js";
import { exactInteger } from "./ai-funded-metering-helpers.js";

/** Only settled credit debits use these ledger kinds. Holds, expiry and provider costs are separate. */
export async function readDailyCreditSpend(db: PlatformDB, identity: FundedAiIdentity, asOf: string): Promise<number> {
  const start = new Date(asOf);
  start.setUTCHours(0, 0, 0, 0);
  const { spend } = await db.executor.selectFrom("ai_funded_credit_ledger")
    .select(sql<string>`COALESCE(-SUM(amount_microusd), 0)`.as("spend"))
    .where("owner_id", "=", identity.ownerId)
    .where("machine_id", "=", identity.machineId)
    .where("runtime_slot", "=", identity.runtimeSlot)
    .where("kind", "in", ["promotional_debit", "addon_debit"])
    .where("created_at", ">=", start.toISOString())
    .where("created_at", "<=", asOf)
    .executeTakeFirstOrThrow();
  return exactInteger(spend);
}
