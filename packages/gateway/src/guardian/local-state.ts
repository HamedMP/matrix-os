import { sql, type ColumnType, type Kysely, type Transaction } from "kysely";

/**
 * The VPS mirror of the owner's Guardian state (spec 2711): the mute flag, the
 * UTC daily message count, the "Matrix Guardian" chat and whether the first
 * successful chat was reported. The platform enforces the same limits; this
 * copy refuses messages on its own even if the platform asks for them.
 */

export const GUARDIAN_DAILY_MESSAGE_LIMIT = 3;

interface GuardianLocalStateTable {
  owner_id: string;
  muted: ColumnType<boolean, boolean | undefined, boolean>;
  messages_day: ColumnType<string | null, string | null | undefined, string | null>;
  messages_today: ColumnType<number, number | undefined, number>;
  thread_id: ColumnType<string | null, string | null | undefined, string | null>;
  first_chat_reported: ColumnType<boolean, boolean | undefined, boolean>;
  updated_at: ColumnType<Date, Date | undefined, Date>;
}

export interface GuardianLocalStateDatabase {
  guardian_local_state: GuardianLocalStateTable;
}

type Executor = Kysely<GuardianLocalStateDatabase> | Transaction<GuardianLocalStateDatabase>;

export interface GuardianLocalSnapshot {
  muted: boolean;
  messagesToday: number;
}

/** UTC calendar day, the same day boundary the platform uses. */
export function guardianUtcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Additive and idempotent; an advisory lock keeps concurrent gateway starts from racing. */
export async function bootstrapGuardianLocalState(db: Kysely<GuardianLocalStateDatabase>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix-guardian-local-state', 0))`.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS guardian_local_state (
        owner_id TEXT PRIMARY KEY CHECK (char_length(owner_id) BETWEEN 1 AND 128),
        muted BOOLEAN NOT NULL DEFAULT false,
        messages_day TEXT CHECK (messages_day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
        messages_today INTEGER NOT NULL DEFAULT 0 CHECK (messages_today >= 0),
        thread_id TEXT CHECK (char_length(thread_id) <= 160),
        first_chat_reported BOOLEAN NOT NULL DEFAULT false,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(trx);
  });
}

export function createGuardianLocalState(db: Kysely<GuardianLocalStateDatabase>, ownerId: string) {
  async function ensureRow(executor: Executor): Promise<void> {
    await executor.insertInto("guardian_local_state").values({ owner_id: ownerId })
      .onConflict((conflict) => conflict.column("owner_id").doNothing()).execute();
  }

  return {
    async snapshot(now: Date): Promise<GuardianLocalSnapshot> {
      const row = await db.selectFrom("guardian_local_state").select(["muted", "messages_day", "messages_today"])
        .where("owner_id", "=", ownerId).executeTakeFirst();
      if (!row) return { muted: false, messagesToday: 0 };
      return { muted: row.muted, messagesToday: row.messages_day === guardianUtcDay(now) ? row.messages_today : 0 };
    },

    async setMuted(muted: boolean): Promise<void> {
      await db.insertInto("guardian_local_state").values({ owner_id: ownerId, muted })
        .onConflict((conflict) => conflict.column("owner_id").doUpdateSet({ muted, updated_at: new Date() })).execute();
    },

    /** Undoes a mute change only if nothing changed it since, so a newer change is never overwritten. */
    async restoreMuted(from: boolean, to: boolean): Promise<void> {
      await db.updateTable("guardian_local_state").set({ muted: to, updated_at: new Date() })
        .where("owner_id", "=", ownerId).where("muted", "=", from).execute();
    },

    async isFirstChatReported(): Promise<boolean> {
      const row = await db.selectFrom("guardian_local_state").select("first_chat_reported")
        .where("owner_id", "=", ownerId).executeTakeFirst();
      return row?.first_chat_reported ?? false;
    },

    async markFirstChatReported(): Promise<void> {
      await db.insertInto("guardian_local_state").values({ owner_id: ownerId, first_chat_reported: true })
        .onConflict((conflict) => conflict.column("owner_id").doUpdateSet({ first_chat_reported: true, updated_at: new Date() }))
        .execute();
    },

    /** Takes the owner's row lock, so deliveries for one owner run one at a time until commit. */
    async lockForDelivery(trx: Transaction<GuardianLocalStateDatabase>): Promise<void> {
      await ensureRow(trx);
      await trx.selectFrom("guardian_local_state").select("owner_id").where("owner_id", "=", ownerId)
        .forUpdate().executeTakeFirstOrThrow();
    },

    /**
     * Spends one of today's slots in a single guarded UPDATE. The count resets
     * only when the stored day is strictly earlier than today. Null means the
     * owner is muted or today's limit is reached; nothing is written then.
     */
    async reserveSlot(trx: Transaction<GuardianLocalStateDatabase>, now: Date): Promise<{ threadId: string | null } | null> {
      const today = guardianUtcDay(now);
      const rolled = sql<boolean>`(messages_day IS NULL OR messages_day < ${today})`;
      const result = await sql<{ thread_id: string | null }>`
        UPDATE guardian_local_state SET
          messages_today = CASE WHEN ${rolled} THEN 1 ELSE messages_today + 1 END,
          messages_day = CASE WHEN ${rolled} THEN ${today} ELSE messages_day END,
          updated_at = ${now}
        WHERE owner_id = ${ownerId} AND NOT muted
          AND (${rolled} OR messages_today < ${GUARDIAN_DAILY_MESSAGE_LIMIT})
        RETURNING thread_id
      `.execute(trx);
      const row = result.rows[0];
      return row ? { threadId: row.thread_id } : null;
    },

    async setThread(trx: Transaction<GuardianLocalStateDatabase>, threadId: string): Promise<void> {
      await trx.updateTable("guardian_local_state").set({ thread_id: threadId, updated_at: new Date() })
        .where("owner_id", "=", ownerId).execute();
    },
  };
}

export type GuardianLocalState = ReturnType<typeof createGuardianLocalState>;
