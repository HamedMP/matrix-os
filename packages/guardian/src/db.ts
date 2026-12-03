import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql, type ColumnType, type Generated, type Selectable } from "kysely";
import pg from "pg";

// The Guardian's own Postgres store (GUARDIAN_DATABASE_URL). Platform data is
// reached only through the internal Guardian API, never this database.

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export interface GuardianCasesTable {
  id: string;
  clerk_user_id: string;
  dedup_key: string;
  rule_id: string;
  error_class: string | null;
  diagnosis: string | null;
  confidence: number | null;
  message_status: Generated<string>;
  slack_ts: string | null;
  created_at: Timestamp;
}

export interface GuardianMemoryTable {
  clerk_user_id: string;
  notes: Generated<string>;
  session_id: string | null;
  updated_at: Timestamp;
}

export interface GuardianFleetAlertsTable {
  error_class: string;
  window_start: Timestamp;
  count: Generated<number>;
  acked_at: Date | string | null;
}

export interface GuardianSpendTable {
  // NUMERIC arrives from pg as a string to keep precision.
  day: string;
  usd: ColumnType<string, number | string, number | string>;
}

export interface GuardianDatabase {
  guardian_cases: GuardianCasesTable;
  guardian_memory: GuardianMemoryTable;
  guardian_fleet_alerts: GuardianFleetAlertsTable;
  guardian_spend: GuardianSpendTable;
}

export type GuardianCase = Selectable<GuardianCasesTable>;

export interface NewGuardianCase {
  clerkUserId: string;
  dedupKey: string;
  ruleId: string;
  errorClass?: string | null;
}

export interface GuardianStore {
  /** Inserts a case, or returns the existing case for the same dedup key. */
  upsertCase(input: NewGuardianCase): Promise<{ case: GuardianCase; created: boolean }>;
  /** Atomically adds usd to the day's spend and returns the new total. */
  addSpend(day: string, usd: number): Promise<number>;
  /** True while the day's recorded spend is below cap. */
  canSpend(day: string, cap: number): Promise<boolean>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function assertDay(day: string): void {
  if (!DAY.test(day)) throw new RangeError("guardian spend day must be YYYY-MM-DD");
}

export function createGuardianDb(databaseUrl: string): Kysely<GuardianDatabase> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
  });
  pool.on("error", error => console.error("[guardian-db] idle client error:", error.message));
  return new Kysely<GuardianDatabase>({ dialect: new PostgresDialect({ pool }) });
}

export function createGuardianStore(db: Kysely<GuardianDatabase>): GuardianStore {
  return {
    async upsertCase(input) {
      const inserted = await db.insertInto("guardian_cases")
        .values({
          id: randomUUID(),
          clerk_user_id: input.clerkUserId,
          dedup_key: input.dedupKey,
          rule_id: input.ruleId,
          error_class: input.errorClass ?? null,
          diagnosis: null,
          confidence: null,
          slack_ts: null,
        })
        .onConflict(oc => oc.column("dedup_key").doNothing())
        .returningAll()
        .executeTakeFirst();
      if (inserted) return { case: inserted, created: true };
      const existing = await db.selectFrom("guardian_cases").selectAll()
        .where("dedup_key", "=", input.dedupKey)
        .executeTakeFirstOrThrow();
      return { case: existing, created: false };
    },

    async addSpend(day, usd) {
      assertDay(day);
      if (!Number.isFinite(usd) || usd < 0) throw new RangeError("guardian spend usd must be a finite non-negative number");
      const row = await db.insertInto("guardian_spend")
        .values({ day, usd })
        .onConflict(oc => oc.column("day").doUpdateSet({ usd: sql`guardian_spend.usd + excluded.usd` }))
        .returning("usd")
        .executeTakeFirstOrThrow();
      return Number(row.usd);
    },

    async canSpend(day, cap) {
      assertDay(day);
      const row = await db.selectFrom("guardian_spend").select("usd").where("day", "=", day).executeTakeFirst();
      return Number(row?.usd ?? 0) < cap;
    },
  };
}
