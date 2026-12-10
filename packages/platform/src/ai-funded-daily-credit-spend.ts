import type { FundedAiIdentity } from "@matrix-os/contracts";
import type { CreditUsageInterval } from "@matrix-os/contracts/ai-usage";
import { sql } from "kysely";
import type { PlatformDB } from "./db.js";
import { exactInteger } from "./ai-funded-metering-helpers.js";

/** Only settled credit debits use these ledger kinds. Holds, expiry and provider costs are separate. */
export async function readDailyCreditSpend(db: PlatformDB, identity: FundedAiIdentity, asOf: string): Promise<number> {
  const start = new Date(asOf);
  start.setUTCHours(0, 0, 0, 0);
  const { spend } = await debitTotal(db, identity, asOf)
    .where("created_at", ">=", start.toISOString()).executeTakeFirstOrThrow();
  return exactInteger(spend);
}

function debitTotal(db: PlatformDB, identity: FundedAiIdentity, asOf: string) {
  return db.executor.selectFrom("ai_funded_credit_ledger")
    .select(sql<string>`COALESCE(-SUM(amount_microusd), 0)`.as("spend"))
    .where("owner_id", "=", identity.ownerId)
    .where("machine_id", "=", identity.machineId)
    .where("runtime_slot", "=", identity.runtimeSlot)
    .where("kind", "in", ["promotional_debit", "addon_debit"])
    .where("created_at", "<=", asOf);
}

export async function readCreditUsage(db: PlatformDB, identity: FundedAiIdentity, range: CreditUsageInterval, asOf: string) {
  // The ledger stores canonical UTC ISO strings. Convert the two local midnights
  // once so the textual timestamp column remains available to the range index.
  const midnight = (day: string, offsetDays: number) => sql<string>`to_char(
    (((${day}::date + ${offsetDays}::int)::timestamp AT TIME ZONE ${range.timeZone}) AT TIME ZONE 'UTC'),
    'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const { spend } = await debitTotal(db, identity, asOf).where("created_at", ">=", midnight(range.fromDay, 0))
    .where("created_at", "<", midnight(range.throughDay, 1)).executeTakeFirstOrThrow();
  return { ...range, asOf, spentMicrousd: exactInteger(spend) };
}
