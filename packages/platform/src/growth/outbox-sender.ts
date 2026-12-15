import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import { GROWTH_MAIL_TIMEOUT_MS, GrowthMailError, type GrowthMailer } from './growth-mailer.js';
import type { VerifiedEmailReader } from './clerk-email.js';
import { prepareInviteClaimToken } from './holds-repository.js';
import { getFreeRegion } from './regions-repository.js';

/**
 * Durable invite outbox sender (spec 2793 R-WL-5, §10). Picks due rows with
 * `FOR UPDATE SKIP LOCKED` so two workers never send one row, reads the
 * address from Clerk outside any transaction, and gives each attempt 10 s.
 * At most 5 attempts with exponential backoff; then the row is marked failed
 * and the hold stays valid (the owner still sees it in-app). No address or
 * provider detail is ever logged.
 */
export const MAX_OUTBOX_ATTEMPTS = 5;
const BACKOFF_BASE_MS = 60_000;
const BATCH = 20;

export interface OutboxSenderDeps {
  db: PlatformDB;
  mailer: GrowthMailer;
  emails: VerifiedEmailReader;
  claimTokenKey: Buffer;
  /** Absolute claim page URL for a token, e.g. `${appOrigin}/claim/${token}`. */
  claimUrl: (token: string) => string;
  now?: () => Date;
  log?: (message: string) => void;
}

type Claimed = { id: string; hold_id: string; clerk_user_id: string; generation: number; attempts: number; lease_token: string };

/** One attempt leases one row, so a slow batch never lets another pass take rows it has not started. */
const ROW_LEASE_MS = 2 * 60_000;

export async function sendDueInvites(deps: OutboxSenderDeps): Promise<{ sent: number; failed: number; retried: number }> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((message: string) => console.warn(message));
  const at = now();
  // A final attempt whose worker stopped before recording a result is failed once its lease ends.
  const abandoned = await deps.db.executor.updateTable('growth_outbox').set({ failed_at: at.toISOString(), last_error_code: 'abandoned', lease_token: null })
    .where('sent_at', 'is', null).where('failed_at', 'is', null).where('attempts', '>=', MAX_OUTBOX_ATTEMPTS)
    .where(sql<boolean>`next_at <= ${at.toISOString()}::timestamptz`).returning('id').execute();
  if (abandoned.length > 0) log(`[growth] ${abandoned.length} invite email(s) abandoned after their last attempt`);
  const result = { sent: 0, failed: 0, retried: 0 };
  for (let index = 0; index < BATCH; index += 1) {
    const leaseAt = now();
    const row = (await sql<Claimed>`
      UPDATE growth_outbox SET next_at = ${new Date(leaseAt.getTime() + ROW_LEASE_MS).toISOString()}::timestamptz,
        attempts = attempts + 1, lease_token = gen_random_uuid()
      WHERE id IN (
        SELECT id FROM growth_outbox
        WHERE sent_at IS NULL AND failed_at IS NULL AND next_at <= ${leaseAt.toISOString()}::timestamptz AND attempts < ${MAX_OUTBOX_ATTEMPTS}
        ORDER BY next_at LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING id, hold_id, clerk_user_id, generation, attempts, lease_token
    `.execute(deps.db.executor)).rows[0];
    if (!row) break;
    const outcome = await sendOne(deps, row, now);
    const done = now();
    const doneAt = done.toISOString();
    // Every completion write is guarded by the lease: a pass that lost the row writes nothing.
    const owned = deps.db.executor.updateTable('growth_outbox').where('id', '=', row.id).where('lease_token', '=', row.lease_token);
    if (outcome === 'sent') {
      await owned.set({ sent_at: doneAt, last_error_code: null, lease_token: null }).execute();
      result.sent += 1;
      continue;
    }
    if (outcome === 'hold_closed' || outcome === 'token_unavailable') {
      await owned.set({ failed_at: doneAt, last_error_code: outcome, lease_token: null }).execute();
      continue;
    }
    const final = row.attempts >= MAX_OUTBOX_ATTEMPTS;
    await owned.set({
      last_error_code: outcome, lease_token: null,
      ...(final ? { failed_at: doneAt } : { next_at: new Date(done.getTime() + BACKOFF_BASE_MS * 2 ** (row.attempts - 1)).toISOString() }),
    }).execute();
    if (final) {
      result.failed += 1;
      log(`[growth] invite email failed after ${MAX_OUTBOX_ATTEMPTS} attempts (${outcome})`);
    } else result.retried += 1;
  }
  return result;
}

async function sendOne(deps: OutboxSenderDeps, row: Claimed, now: () => Date): Promise<'sent' | 'hold_closed' | 'token_unavailable' | 'no_email' | GrowthMailError['code'] | 'unavailable'> {
  const hold = await deps.db.executor.selectFrom('growth_waitlist_holds')
    .select(['region_id', 'expires_at']).where('id', '=', row.hold_id)
    .where('claimed_at', 'is', null).where('released_at', 'is', null).executeTakeFirst();
  if (!hold || +new Date(hold.expires_at) <= +now()) return 'hold_closed';
  let to: string | null;
  try {
    to = await deps.emails.read(row.clerk_user_id);
  } catch (error: unknown) {
    void error;
    return 'unavailable';
  }
  if (!to) return 'no_email';
  const token = await prepareInviteClaimToken(deps.db, {
    holdId: row.hold_id, outboxId: row.id, generation: row.generation, leaseToken: row.lease_token, key: deps.claimTokenKey, at: now(),
  });
  if (!token) return 'token_unavailable';
  const region = await getFreeRegion(deps.db, hold.region_id);
  if (+new Date(hold.expires_at) <= +now()) return 'hold_closed';
  try {
    await deps.mailer.sendWaitlistInvite({
      to, claimUrl: deps.claimUrl(token), regionLabel: region?.label ?? hold.region_id,
      expiresAt: new Date(hold.expires_at).toISOString(), signal: AbortSignal.timeout(GROWTH_MAIL_TIMEOUT_MS),
      idempotencyKey: `waitlist-invite/${row.hold_id}/${row.generation}`,
    });
    return 'sent';
  } catch (error: unknown) {
    if (error instanceof GrowthMailError) return error.code;
    return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'timeout' : 'provider_unavailable';
  }
}
