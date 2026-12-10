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
  // The UTC range keeps the owner/machine/slot timestamp index usable. Compare
  // local dates inside it because some zones turn the clock back at midnight.
  const utcBound = (day: string, offsetDays: number) => sql<string>`to_char(
    ${day}::date + ${offsetDays}::int, 'YYYY-MM-DD"T"00:00:00.000"Z"')`;
  const zone = new Intl.DateTimeFormat("en", { timeZone: range.timeZone }).resolvedOptions().timeZone;
  // ICU interprets signed offsets as ISO offsets. PostgreSQL text zones use the
  // opposite POSIX sign, while its interval overload agrees with ISO.
  const zoneParam = /^[+-]/.test(zone) ? sql`${zone}::interval` : sql`${zone}::text`;
  const localDate = sql`(created_at::timestamptz AT TIME ZONE ${zoneParam})::date`;
  const { spend } = await debitTotal(db, identity, asOf)
    .where("created_at", ">=", utcBound(range.fromDay, -1))
    .where("created_at", "<", utcBound(range.throughDay, 2))
    .where(sql<boolean>`${localDate} BETWEEN ${range.fromDay}::date AND ${range.throughDay}::date`)
    .executeTakeFirstOrThrow();
  return { ...range, asOf, spentMicrousd: exactInteger(spend) };
}
