import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';

/**
 * Spec 2731 decision Q2 (ENG-623): fleet comps. This module holds what
 * granting a comp needs: its id prefix and the per-owner lock. The expiry
 * pass that suspends owners whose comp ran out, and the dispatcher recheck,
 * ship in the next layer of this stack (#3904).
 */

export const FLEET_COMP_ID_PREFIX = 'fleet-comp-';

/**
 * The per-owner lock shared by granting a comp (add a month, at claim) and by
 * the expiry pass. Holding it across "check paid access, then queue a
 * suspension" means an extension either commits first (expiry then sees the
 * new override) or runs after (and cancels the suspension expiry queued).
 */
export function addMonthLockScope(clerkUserId: string): string {
  return `fleet-add-month:${clerkUserId}`;
}

export async function lockAddMonthScope(trx: PlatformDB, clerkUserId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${addMonthLockScope(clerkUserId)}, 0))`.execute(trx.executor);
}
