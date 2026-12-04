import { sql, type Kysely } from "kysely";
import type { GuardianCase, GuardianDatabase } from "./db.js";

// Case row updates for case handling: outcome, Slack thread and the single
// deferred message retry for a sleeping or unreachable VPS.

export interface CasePatch {
  diagnosis?: string | null;
  confidence?: number | null;
  message_status?: string;
  slack_ts?: string | null;
  user_message?: string | null;
  surface?: "vps" | "pre_vps" | null;
  retry_after?: Date | null;
  give_up_at?: Date | null;
}

export interface CaseStore {
  update(id: string, patch: CasePatch): Promise<void>;
  /**
   * Claims up to `limit` cases whose retry is due and not yet abandoned. A
   * claim clears retry_after in the same statement, so each case is retried
   * at most once, even by concurrent sweeps.
   */
  claimDueRetries(now: Date, limit: number): Promise<GuardianCase[]>;
  /** Abandons retries past give_up_at; returns how many. */
  expireRetries(now: Date): Promise<number>;
}

export function createCaseStore(db: Kysely<GuardianDatabase>): CaseStore {
  return {
    async update(id, patch) {
      if (Object.keys(patch).length === 0) return;
      await db.updateTable("guardian_cases").set(patch).where("id", "=", id).execute();
    },

    async claimDueRetries(now, limit) {
      const result = await sql<GuardianCase>`
        UPDATE guardian_cases SET retry_after = NULL
        WHERE id IN (
          SELECT id FROM guardian_cases
          WHERE retry_after IS NOT NULL AND retry_after <= ${now} AND give_up_at > ${now}
          ORDER BY retry_after
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        ) AND retry_after IS NOT NULL
        RETURNING *`.execute(db);
      return result.rows;
    },

    async expireRetries(now) {
      const result = await db.updateTable("guardian_cases")
        .set({ retry_after: null, message_status: "retry_expired" })
        .where("retry_after", "is not", null)
        .where("give_up_at", "<=", now)
        .returning("id")
        .execute();
      return result.length;
    },
  };
}
