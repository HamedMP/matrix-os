import { randomUUID } from "node:crypto";
import { INTERVIEW_LIMITS, INVITATION_REVIEW_PROGRESS } from "@matrix-os/contracts/discovery";
import { sql } from "kysely";
import type { DiscoveryDb, DiscoveryTrx } from "./database.js";

export const REMINDER_LEASE_MS = 5 * 60_000;
/**
 * The delivery deadline every reminder adapter must honour: a call either reaches the person
 * within this time of being handed over, or never does. An adapter that queues or retries must
 * drop the reminder once it is this old. It equals the reminder gap, so an attempt that is
 * given up on has also served its full cooldown.
 */
export const REMINDER_DELIVERY_DEADLINE_MS = INTERVIEW_LIMITS.remindMinGapMs;
export type DeliveryOutcome = "accepted" | "not_delivered" | "unknown";

interface ReminderClaim {
  id: string;
  reminder_claim_id: string;
}

export type ReminderAttempt = ReminderClaim & { outcome: DeliveryOutcome };

/** The idempotency scope of the adapter that reaches each kind of participant today, or null. */
export interface ReminderScopes {
  member: string | null;
  external: string | null;
}

/**
 * One logical reminder owns one claim ID (its idempotency key) from the first attempt until
 * the adapter confirms a durable outcome for that key:
 * - accepted: the reminder is counted and the key is retired;
 * - not delivered on the key's only attempt: nothing was sent and nothing else can send, so
 *   the key is retired and the next click starts a new reminder;
 * - anything else leaves the claim unresolved (`reminder_unresolved_at`). A timed-out or failed
 *   call may still deliver, so a later refusal proves nothing about it. The same key is retried
 *   until the adapter accepts it, and no new key is minted meanwhile.
 * Every attempt records when it was handed over (`reminder_attempted_at`). A key is given up
 * without an outcome only once REMINDER_DELIVERY_DEADLINE_MS has passed since the latest one.
 * A claim whose key the current adapter cannot confirm is never replayed: see reconcileReminders.
 */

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
        // Any attempt may deliver until its outcome is recorded. A retry that is then refused
        // still moves this forward: that can lengthen the wait, never shorten it.
        reminder_attempted_at: at,
        // Taking over an existing claim means an earlier attempt has no recorded outcome.
        reminder_unresolved_at: sql<Date | null>`CASE WHEN reminder_claim_id IS NULL THEN NULL ELSE COALESCE(reminder_unresolved_at, ${at}) END`,
      }))
      .where("interview_id", "=", interviewId)
      .where("id", "in", ids)
      .where("status", "in", ["invited", "in_progress", "abandoned"])
      // Eligibility follows the completion record, not what the roster shows yet.
      .where("completed_at", "is", null)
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

/**
 * Fence writes by both logical claim ID and attempt lease, under the programme lock.
 * A refusal settles as `unknown` when an earlier attempt for the same key is unresolved.
 */
export async function settleReminders(trx: DiscoveryTrx, attempts: ReminderAttempt[], at: Date, completedAt: Date) {
  const settled = { accepted: [] as string[], not_delivered: [] as string[], unknown: [] as string[] };
  const clearClaim = { reminder_claim_id: null, reminder_claim_scope: null, reminder_claimed_at: null, reminder_unresolved_at: null, reminder_attempted_at: null };
  const leased = (outcome: DeliveryOutcome) => {
    const matches = attempts.filter((attempt) => attempt.outcome === outcome);
    if (!matches.length) return null;
    return trx.updateTable("discovery_invitations")
      .where("reminder_claimed_at", "=", at)
      .where((eb) => eb.or(matches.map((attempt) => eb.and([
        eb("id", "=", attempt.id), eb("reminder_claim_id", "=", attempt.reminder_claim_id),
      ]))));
  };
  const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);

  const accepted = await leased("accepted")
    ?.set((eb) => ({ ...clearClaim, remind_count: eb("remind_count", "+", 1) as never, last_reminded_at: completedAt, updated_at: completedAt }))
    .returning("id").execute();
  settled.accepted = ids(accepted ?? []);

  // A refusal is final only when this is the key's one attempt: no earlier attempt is
  // unresolved, or the claim has no scope and so was never retried.
  const refused = await leased("not_delivered")
    ?.where((eb) => eb.or([eb("reminder_unresolved_at", "is", null), eb("reminder_claim_scope", "is", null)]))
    .set(clearClaim).returning("id").execute();
  settled.not_delivered = ids(refused ?? []);
  const refusedRetry = await leased("not_delivered")?.set({ reminder_claimed_at: null }).returning("id").execute();

  const unknown = await leased("unknown")
    ?.set((eb) => ({ reminder_claimed_at: null, reminder_unresolved_at: eb.fn.coalesce("reminder_unresolved_at", eb.val(completedAt)) }))
    .returning("id").execute();
  settled.unknown = [...ids(refusedRetry ?? []), ...ids(unknown ?? [])];
  return settled;
}

/**
 * Reconciles claims whose key the current adapter cannot confirm: a claim from before keys
 * existed, one made through an adapter with no idempotency scope, or one from a scope that has
 * since been replaced. Such a key is never replayed. Under the programme lock:
 * 1. the claim gets a durable unresolved status, and
 * 2. once the delivery deadline has passed since the latest attempt that may still deliver, it
 *    is settled as one sent reminder, dated at that attempt. The person may have received it,
 *    so it counts against the limit and the next reminder is a new one. The key is kept until
 *    then: an earlier attempt being old says nothing about a retry made since. A claim from
 *    before attempts were recorded is dated from when it became unresolved.
 * Returns the interviews whose invitations were settled.
 */
export async function reconcileReminders(trx: DiscoveryTrx, programmeId: string, scopes: ReminderScopes, at: Date): Promise<string[]> {
  const deadlineCutoff = new Date(at.getTime() - REMINDER_DELIVERY_DEADLINE_MS);
  const unconfirmable = () => trx.updateTable("discovery_invitations").where("programme_id", "=", programmeId).where(unconfirmableClaim(scopes, at));
  // The lease timestamp stays, so a holder that returns late can still record its outcome.
  await unconfirmable().where("reminder_unresolved_at", "is", null).set({ reminder_unresolved_at: at }).execute();
  const rows = await unconfirmable().where("reminder_unresolved_at", "is not", null).where(LATEST_ATTEMPT, "<=", deadlineCutoff)
    .set({
      remind_count: sql<number>`LEAST(remind_count + 1, ${INTERVIEW_LIMITS.remindMaxPerPerson})`,
      last_reminded_at: LATEST_ATTEMPT,
      updated_at: at,
      reminder_claim_id: null, reminder_claim_scope: null, reminder_claimed_at: null, reminder_unresolved_at: null, reminder_attempted_at: null,
    })
    .returning("interview_id").execute();
  return rows.map((row) => row.interview_id);
}

const LATEST_ATTEMPT = sql<Date>`COALESCE(discovery_invitations.reminder_attempted_at, discovery_invitations.reminder_unresolved_at)`;

/** A claim with no live lease whose key the adapter for its participant cannot confirm today. */
function unconfirmableClaim(scopes: ReminderScopes, at: Date) {
  const leaseCutoff = new Date(at.getTime() - REMINDER_LEASE_MS);
  const replaced = (scope: string | null) => (scope === null ? sql<boolean>`TRUE` : sql<boolean>`discovery_invitations.reminder_claim_scope IS DISTINCT FROM ${scope}`);
  return sql<boolean>`(
    discovery_invitations.reminder_claim_id IS NOT NULL
    AND (discovery_invitations.reminder_claimed_at IS NULL OR discovery_invitations.reminder_claimed_at <= ${leaseCutoff})
    AND EXISTS (
      SELECT 1 FROM discovery_participants p
      WHERE p.id = discovery_invitations.participant_id
        AND ((p.kind = 'member' AND ${replaced(scopes.member)}) OR (p.kind = 'external' AND ${replaced(scopes.external)}))
    )
  )`;
}

/**
 * One page of programmes holding a claim reconcileReminders can act on now: one to mark
 * unresolved, or one whose delivery deadline has passed. Claims it cannot settle (a live lease,
 * the current scope, a deadline still running) are filtered out before the limit, so they
 * cannot fill a page. Pages are in programme ID order and start after `after`.
 */
export async function reconcilableProgrammes(db: DiscoveryDb, scopes: ReminderScopes, at: Date, after: string | null, limit: number): Promise<string[]> {
  const deadlineCutoff = new Date(at.getTime() - REMINDER_DELIVERY_DEADLINE_MS);
  const rows = await db.selectFrom("discovery_invitations").select("programme_id").distinct()
    .where(unconfirmableClaim(scopes, at))
    .where((eb) => eb.or([eb("reminder_unresolved_at", "is", null), eb(LATEST_ATTEMPT, "<=", deadlineCutoff)]))
    .$if(after !== null, (qb) => qb.where("programme_id", ">", after!))
    .orderBy("programme_id", "asc").limit(limit).execute();
  return rows.map((row) => row.programme_id);
}
