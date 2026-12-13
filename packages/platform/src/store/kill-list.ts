import { sql } from 'kysely';
import { STORE_KILL_LIST_MAX, StoreError, storeKillListPayload, type StoreKillAction, type StoreKillList } from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';
import type { StoreSigner } from './signing.js';

/**
 * The signed kill list every computer polls (spec 2786, kill-list trust). The sequence is the
 * highest row `seq`. Moderation actions commit in the order they draw `seq` (applyKillAction), so
 * one sequence names one set of listings, quarantining or releasing anything moves it forward and
 * a replayed older list loses. The list is read in one statement, so it is one committed state.
 */
export async function signedKillList(db: PlatformDB, signer: StoreSigner, now: () => Date = () => new Date()): Promise<StoreKillList> {
  const rows = await db.executor.selectFrom('store_kill_list').select(['listing_id', 'quarantined', 'seq']).orderBy('listing_id').execute();
  const listingIds = rows.filter(r => r.quarantined).map(r => r.listing_id);
  if (listingIds.length > STORE_KILL_LIST_MAX) throw new StoreError('busy');
  const sequence = rows.reduce((max, r) => Math.max(max, Number(r.seq)), 0);
  const issuedAt = now().toISOString();
  const payload = storeKillListPayload({ sequence, issuedAt, listingIds });
  return { format: 'matrix-store-kill/1', sequence, issuedAt, listingIds, keyId: signer.keyId, signature: signer.signPayload(payload) };
}

/**
 * Operator action: one upsert with a fresh sequence value (idempotent per listing).
 *
 * Actions are serialized across every platform instance by one transaction-scoped advisory lock,
 * taken before the sequence value is drawn and held until the action commits; a second action
 * waits its turn. Without the lock an action with a lower `seq` could commit after one with a
 * higher `seq`, and the list published in between would share its sequence with a later,
 * different list.
 */
export async function applyKillAction(db: PlatformDB, action: StoreKillAction, actor: string, now: Date = new Date()): Promise<{ sequence: number }> {
  const quarantined = action.type === 'quarantine';
  const reason = action.type === 'quarantine' ? action.reason : '';
  return db.transaction(async trx => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix-store-kill-list', 0))`.execute(trx.executor);
    const listing = await trx.executor.selectFrom('store_listings').select('id').where('id', '=', action.listingId).executeTakeFirst();
    if (!listing) throw new StoreError('not_found');
    const row = await sql<{ seq: string }>`
      INSERT INTO store_kill_list (listing_id, quarantined, reason, seq, actor, updated_at)
      VALUES (${action.listingId}, ${quarantined}, ${reason}, nextval('store_kill_list_seq'), ${actor}, ${now.toISOString()})
      ON CONFLICT (listing_id) DO UPDATE SET quarantined = EXCLUDED.quarantined, reason = EXCLUDED.reason, seq = EXCLUDED.seq, actor = EXCLUDED.actor, updated_at = EXCLUDED.updated_at
      RETURNING seq::text AS seq
    `.execute(trx.executor);
    return { sequence: Number(row.rows[0]!.seq) };
  });
}
