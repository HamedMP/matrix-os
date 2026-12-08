import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import { GROWTH_MAIL_TIMEOUT_MS, GrowthMailError, type GrowthMailer } from './growth-mailer.js';
import type { VerifiedEmailReader } from './clerk-email.js';
import { rotateClaimToken } from './holds-repository.js';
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
  /** Absolute claim page URL for a token, e.g. `${appOrigin}/claim/${token}`. */
  claimUrl: (token: string) => string;
  now?: () => Date;
  log?: (message: string) => void;
}

type Claimed = { id: string; hold_id: string; clerk_user_id: string; attempts: number };

export async function sendDueInvites(deps: OutboxSenderDeps): Promise<{ sent: number; failed: number; retried: number }> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((message: string) => console.warn(message));
  const at = now();
  // Lease due rows by pushing next_at forward in one statement; a crashed
  // worker's rows come due again after the lease.
  const leaseUntil = new Date(at.getTime() + 5 * 60_000).toISOString();
  const claimed = (await sql<Claimed>`
    UPDATE growth_outbox SET next_at = ${leaseUntil}::timestamptz, attempts = attempts + 1
    WHERE id IN (
      SELECT id FROM growth_outbox
      WHERE sent_at IS NULL AND failed_at IS NULL AND next_at <= ${at.toISOString()}::timestamptz AND attempts < ${MAX_OUTBOX_ATTEMPTS}
      ORDER BY next_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
    )
    RETURNING id, hold_id, clerk_user_id, attempts
  `.execute(deps.db.executor)).rows;
  const result = { sent: 0, failed: 0, retried: 0 };
  for (const row of claimed) {
    const outcome = await sendOne(deps, row);
    const doneAt = now().toISOString();
    if (outcome === 'sent') {
      await deps.db.executor.updateTable('growth_outbox').set({ sent_at: doneAt, last_error_code: null })
        .where('id', '=', row.id).execute();
      result.sent += 1;
      continue;
    }
    if (outcome === 'skip') {
      // The hold was claimed or released meanwhile: nothing to send.
      await deps.db.executor.updateTable('growth_outbox').set({ failed_at: doneAt, last_error_code: 'hold_closed' })
        .where('id', '=', row.id).execute();
      continue;
    }
    const final = row.attempts >= MAX_OUTBOX_ATTEMPTS;
    await deps.db.executor.updateTable('growth_outbox').set({
      last_error_code: outcome,
      ...(final ? { failed_at: doneAt } : { next_at: new Date(at.getTime() + BACKOFF_BASE_MS * 2 ** (row.attempts - 1)).toISOString() }),
    }).where('id', '=', row.id).execute();
    if (final) {
      result.failed += 1;
      log(`[growth] invite email failed after ${MAX_OUTBOX_ATTEMPTS} attempts (${outcome})`);
    } else result.retried += 1;
  }
  return result;
}

async function sendOne(deps: OutboxSenderDeps, row: Claimed): Promise<'sent' | 'skip' | 'no_email' | GrowthMailError['code'] | 'unavailable'> {
  const hold = await deps.db.executor.selectFrom('growth_waitlist_holds')
    .select(['region_id', 'expires_at']).where('id', '=', row.hold_id)
    .where('claimed_at', 'is', null).where('released_at', 'is', null).executeTakeFirst();
  if (!hold) return 'skip';
  let to: string | null;
  try {
    to = await deps.emails.read(row.clerk_user_id);
  } catch (error: unknown) {
    void error;
    return 'unavailable';
  }
  if (!to) return 'no_email';
  const token = await rotateClaimToken(deps.db, row.hold_id);
  if (!token) return 'skip';
  const region = await getFreeRegion(deps.db, hold.region_id);
  try {
    await deps.mailer.sendWaitlistInvite({
      to, claimUrl: deps.claimUrl(token), regionLabel: region?.label ?? hold.region_id,
      expiresAt: new Date(hold.expires_at).toISOString(), signal: AbortSignal.timeout(GROWTH_MAIL_TIMEOUT_MS),
    });
    return 'sent';
  } catch (error: unknown) {
    if (error instanceof GrowthMailError) return error.code;
    return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'timeout' : 'provider_unavailable';
  }
}
