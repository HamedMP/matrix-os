import { randomUUID } from "node:crypto";
import { INTERVIEW_LIMITS, INVITATION_REVIEW_PROGRESS } from "@matrix-os/contracts/discovery";
import { sql } from "kysely";
import type { DiscoveryTrx } from "./database.js";

export const REMINDER_LEASE_MS = 5 * 60_000;
export type DeliveryOutcome = "accepted" | "not_delivered" | "unknown";

interface ReminderClaim {
  id: string;
  reminder_claim_id: string;
}

export type ReminderAttempt = ReminderClaim & { outcome: DeliveryOutcome };

/** Reserve reminders under the programme lock. A replay retains its original claim ID. */
export async function claimReminders(
  trx: DiscoveryTrx,
  interviewId: string,
  targetsByScope: ReadonlyMap<string | null, string[]>,
  at: Date,
): Promise<ReminderClaim[]> {
  const leaseCutoff = new Date(at.getTime() - REMINDER_LEASE_MS);
  const cooldownCutoff = new Date(at.getTime() - INTERVIEW_LIMITS.remindMinGapMs);
  const claims: ReminderClaim[] = [];
  for (const [scope, ids] of targetsByScope) {
    const newClaimId = randomUUID();
    const rows = await trx.updateTable("discovery_invitations")
      .set((eb) => ({
        reminder_claim_id: eb.fn.coalesce("reminder_claim_id", eb.val(newClaimId)),
        reminder_claim_scope: scope,
        reminder_claimed_at: at,
      }))
      .where("interview_id", "=", interviewId)
      .where("id", "in", ids)
      .where("status", "in", ["invited", "in_progress", "abandoned"])
      .where(sql<boolean>`progress IS DISTINCT FROM ${INVITATION_REVIEW_PROGRESS}`)
      .where("remind_count", "<", INTERVIEW_LIMITS.remindMaxPerPerson)
      .where((eb) => eb(eb.fn.coalesce("last_reminded_at", "invited_at"), "<=", cooldownCutoff))
      .where((eb) => eb.or([
        eb("reminder_claim_id", "is", null),
        ...(scope === null ? [] : [eb.and([
          eb("reminder_claim_scope", "=", scope),
          eb.or([eb("reminder_claimed_at", "is", null), eb("reminder_claimed_at", "<=", leaseCutoff)]),
        ])]),
      ]))
      .returning(["id", "reminder_claim_id"])
      .$narrowType<{ reminder_claim_id: string }>()
      .execute();
    claims.push(...rows);
  }
  return claims;
}

/** Fence writes by both logical claim ID and attempt lease, under the programme lock. */
export async function settleReminders(trx: DiscoveryTrx, attempts: ReminderAttempt[], at: Date, completedAt: Date) {
  const settled = { accepted: [] as string[], not_delivered: [] as string[], unknown: [] as string[] };
  const clearClaim = { reminder_claim_id: null, reminder_claim_scope: null, reminder_claimed_at: null };
  for (const outcome of ["accepted", "not_delivered", "unknown"] as const) {
    const matches = attempts.filter((attempt) => attempt.outcome === outcome);
    if (!matches.length) continue;
    const rows = await trx.updateTable("discovery_invitations")
      .where("reminder_claimed_at", "=", at)
      .where((eb) => eb.or(matches.map((attempt) => eb.and([
        eb("id", "=", attempt.id), eb("reminder_claim_id", "=", attempt.reminder_claim_id),
      ]))))
      .set((eb) => {
        if (outcome === "unknown") return { reminder_claimed_at: null };
        if (outcome === "not_delivered") return clearClaim;
        return { ...clearClaim, remind_count: eb("remind_count", "+", 1) as never, last_reminded_at: completedAt, updated_at: completedAt };
      })
      .returning("id").execute();
    settled[outcome] = rows.map((row) => row.id);
  }
  return settled;
}
