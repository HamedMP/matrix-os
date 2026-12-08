import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql, type ColumnType, type Generated, type Selectable } from "kysely";
import pg from "pg";
import { GUARDIAN_MEMORY_NOTES_MAX_BYTES } from "./migrations.js";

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
  user_message: string | null;
  /** Surface the user message was sent to; a retry is abandoned if the user has moved. */
  surface: string | null;
  retry_after: Date | string | null;
  give_up_at: Date | string | null;
  /** A case report Slack has not confirmed yet, with its retry schedule. */
  slack_report: string | null;
  slack_retry_after: Date | string | null;
  slack_give_up_at: Date | string | null;
}

export interface GuardianMemoryTable {
  clerk_user_id: string;
  notes: Generated<string>;
  session_id: string | null;
  resume_count: Generated<number>;
  updated_at: Timestamp;
}

export interface GuardianFleetAlertsTable {
  error_class: string;
  window_start: Timestamp;
  count: Generated<number>;
  acked_at: Date | string | null;
  alerted_at: Date | string | null;
  /** When Slack confirmed the alert; only a posted alert suppresses per-user cases. */
  posted_at: Date | string | null;
}

export interface GuardianFleetUsersTable {
  error_class: string;
  window_start: Date | string;
  clerk_user_id: string;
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
  guardian_fleet_users: GuardianFleetUsersTable;
  guardian_spend: GuardianSpendTable;
}

export type GuardianCase = Selectable<GuardianCasesTable>;

export interface NewGuardianCase {
  clerkUserId: string;
  dedupKey: string;
  ruleId: string;
  errorClass?: string | null;
  /** Diagnosis lease: the retry sweep re-handles the case if it is still unfinished then, until giveUpAt. */
  retryAfter?: Date;
  giveUpAt?: Date;
}

export interface GuardianStore {
  /** Inserts a case, or returns the existing case for the same dedup key. */
  upsertCase(input: NewGuardianCase): Promise<{ case: GuardianCase; created: boolean }>;
  /**
   * Atomically reserves usd against the day's cap. One statement inserts or
   * increments only while the new total stays within capUsd, so concurrent
   * reservations can never overshoot. False when the reservation would.
   */
  reserveSpend(day: string, usd: number, capUsd: number): Promise<boolean>;
  /** Adjusts the day's spend by deltaUsd (actual minus reserved), never below 0; returns the new total. */
  settleSpend(day: string, deltaUsd: number): Promise<number>;
  /**
   * Writes a user's memory notes (capped at 8192 UTF-8 bytes), session and
   * resume count. The count is required: defaulting it would reset the
   * resume cap and let one session grow forever. With `expectedVersion` (from getMemory)
   * it applies only if the row is unchanged since that read, on any worker; false if not.
   */
  saveMemory(clerkUserId: string, notes: string, sessionId: string | null, resumeCount: number, expectedVersion?: string | null): Promise<boolean>;
  /** A user's memory; empty notes, no session and zero resumes when none is stored. */
  getMemory(clerkUserId: string): Promise<GuardianMemory>;
}

export interface GuardianMemory {
  notes: string;
  sessionId: string | null;
  resumeCount: number;
  /** Row version (`xmin`) for a conditional save; null when no row exists. */
  version?: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function assertDay(day: string): void {
  if (!DAY.test(day)) throw new RangeError("guardian spend day must be YYYY-MM-DD");
}

function assertAmount(name: string, value: number, allowNegative = false): void {
  if (!Number.isFinite(value) || (!allowNegative && value < 0)) {
    throw new RangeError(`guardian spend ${name} must be a finite${allowNegative ? "" : " non-negative"} number`);
  }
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
          user_message: null,
          surface: null,
          retry_after: input.retryAfter ?? null,
          give_up_at: input.giveUpAt ?? null,
          slack_report: null,
          slack_retry_after: null,
          slack_give_up_at: null,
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

    async reserveSpend(day, usd, capUsd) {
      assertDay(day);
      assertAmount("usd", usd);
      assertAmount("cap", capUsd);
      const result = await sql<{ day: string }>`
        INSERT INTO guardian_spend (day, usd)
        SELECT ${day}, ${usd}::numeric WHERE ${usd}::numeric <= ${capUsd}::numeric
        ON CONFLICT (day) DO UPDATE SET usd = guardian_spend.usd + EXCLUDED.usd
          WHERE guardian_spend.usd + EXCLUDED.usd <= ${capUsd}::numeric
        RETURNING day`.execute(db);
      return result.rows.length === 1;
    },

    async settleSpend(day, deltaUsd) {
      assertDay(day);
      assertAmount("delta", deltaUsd, true);
      const result = await sql<{ usd: string }>`
        INSERT INTO guardian_spend (day, usd) VALUES (${day}, GREATEST(${deltaUsd}::numeric, 0))
        ON CONFLICT (day) DO UPDATE SET usd = GREATEST(guardian_spend.usd + ${deltaUsd}::numeric, 0)
        RETURNING usd`.execute(db);
      return Number(result.rows[0]?.usd ?? 0);
    },

    async saveMemory(clerkUserId, notes, sessionId, resumeCount, expectedVersion) {
      if (Buffer.byteLength(notes, "utf8") > GUARDIAN_MEMORY_NOTES_MAX_BYTES) {
        throw new RangeError(`guardian memory notes exceed ${GUARDIAN_MEMORY_NOTES_MAX_BYTES} bytes`);
      }
      if (!Number.isInteger(resumeCount) || resumeCount < 0) {
        throw new RangeError("guardian memory resume count must be a non-negative integer");
      }
      const saved = await db.insertInto("guardian_memory")
        .values({ clerk_user_id: clerkUserId, notes, session_id: sessionId, resume_count: resumeCount })
        .onConflict(oc => oc.column("clerk_user_id").doUpdateSet({
          notes, session_id: sessionId, resume_count: resumeCount, updated_at: sql`now()`,
        }).where(sql<boolean>`${expectedVersion === undefined}
          OR guardian_memory.xmin::text IS NOT DISTINCT FROM ${expectedVersion ?? null}`))
        .returning("clerk_user_id")
        .executeTakeFirst();
      return saved !== undefined;
    },

    async getMemory(clerkUserId) {
      const row = await db.selectFrom("guardian_memory")
        .select(["notes", "session_id", "resume_count", sql<string>`xmin::text`.as("version")])
        .where("clerk_user_id", "=", clerkUserId)
        .executeTakeFirst();
      return row
        ? { notes: row.notes, sessionId: row.session_id, resumeCount: row.resume_count, version: row.version }
        : { notes: "", sessionId: null, resumeCount: 0, version: null };
    },
  };
}
