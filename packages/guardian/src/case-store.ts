import { sql, type Kysely } from "kysely";
import type { GuardianCase, GuardianDatabase } from "./db.js";

// Case row updates for case handling: outcome, Slack thread and the single
// deferred message retry for a sleeping or unreachable VPS.

/** Delay between attempts to post a case report Slack did not take; also the claim lease. */
export const SLACK_RETRY_MS = 5 * 60_000;
/** Lease on an unfinished ('pending') case: past it, the retry sweep runs its diagnosis again. */
export const DIAGNOSIS_LEASE_MS = 15 * 60_000;

export interface CasePatch {
  diagnosis?: string | null;
  confidence?: number | null;
  message_status?: string;
  slack_ts?: string | null;
  user_message?: string | null;
  surface?: "vps" | "pre_vps" | null;
  retry_after?: Date | null;
  give_up_at?: Date | null;
  slack_report?: string | null;
  slack_retry_after?: Date | null;
  slack_give_up_at?: Date | null;
}

export interface CaseStore {
  update(id: string, patch: CasePatch): Promise<void>;
  /**
   * Claims up to `limit` cases whose retry is due and not yet abandoned. A
   * claim clears retry_after in the same statement, so each message is retried
   * at most once, even by concurrent sweeps; an unfinished case is re-leased instead.
   */
  claimDueRetries(now: Date, limit: number): Promise<GuardianCase[]>;
  /** Abandons retries past give_up_at; returns how many. */
  expireRetries(now: Date): Promise<number>;
  /** Claims up to `limit` due Slack case posts, leasing each for SLACK_RETRY_MS so concurrent sweeps skip it. */
  claimDueSlackPosts(now: Date, limit: number): Promise<GuardianCase[]>;
  /** Drops Slack case posts past slack_give_up_at; returns how many. */
  expireSlackPosts(now: Date): Promise<number>;
}

export function createCaseStore(db: Kysely<GuardianDatabase>): CaseStore {
  return {
    async update(id, patch) {
      if (Object.keys(patch).length === 0) return;
      await db.updateTable("guardian_cases").set(patch).where("id", "=", id).execute();
    },

    async claimDueRetries(now, limit) {
      const result = await sql<GuardianCase>`
        UPDATE guardian_cases
        SET retry_after = CASE WHEN message_status = 'pending' THEN ${new Date(now.getTime() + DIAGNOSIS_LEASE_MS)}::timestamptz END
        WHERE id IN (
          SELECT id FROM guardian_cases
          WHERE retry_after IS NOT NULL AND retry_after <= ${now} AND give_up_at > ${now}
          ORDER BY retry_after
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        ) AND retry_after <= ${now}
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

    async claimDueSlackPosts(now, limit) {
      const result = await sql<GuardianCase>`
        UPDATE guardian_cases SET slack_retry_after = ${new Date(now.getTime() + SLACK_RETRY_MS)}
        WHERE id IN (
          SELECT id FROM guardian_cases
          WHERE slack_retry_after IS NOT NULL AND slack_retry_after <= ${now} AND slack_give_up_at > ${now}
          ORDER BY slack_retry_after
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        ) AND slack_retry_after <= ${now}
        RETURNING *`.execute(db);
      return result.rows;
    },

    async expireSlackPosts(now) {
      const result = await db.updateTable("guardian_cases")
        .set({ slack_report: null, slack_retry_after: null })
        .where("slack_retry_after", "is not", null)
        .where("slack_give_up_at", "<=", now)
        .returning("id")
        .execute();
      return result.length;
    },
  };
}
