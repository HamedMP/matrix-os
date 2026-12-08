import { sql } from 'kysely';
import { STORE_KILL_LIST_MAX, StoreError, storeKillListPayload, type StoreKillAction, type StoreKillList } from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';
import type { StoreSigner } from './signing.js';

/**
 * The signed kill list every computer polls (spec 2786, kill-list trust). The sequence is the
 * highest row `seq`, drawn from one Postgres sequence, so quarantining or releasing anything moves
 * it forward and a replayed older list loses.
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

/** Operator action: one upsert with a fresh sequence value (idempotent per listing). */
export async function applyKillAction(db: PlatformDB, action: StoreKillAction, actor: string, now: Date = new Date()): Promise<{ sequence: number }> {
  const listing = await db.executor.selectFrom('store_listings').select('id').where('id', '=', action.listingId).executeTakeFirst();
  if (!listing) throw new StoreError('not_found');
  const quarantined = action.type === 'quarantine';
  const reason = action.type === 'quarantine' ? action.reason : '';
  const row = await sql<{ seq: string }>`
    INSERT INTO store_kill_list (listing_id, quarantined, reason, seq, actor, updated_at)
    VALUES (${action.listingId}, ${quarantined}, ${reason}, nextval('store_kill_list_seq'), ${actor}, ${now.toISOString()})
    ON CONFLICT (listing_id) DO UPDATE SET quarantined = EXCLUDED.quarantined, reason = EXCLUDED.reason, seq = EXCLUDED.seq, actor = EXCLUDED.actor, updated_at = EXCLUDED.updated_at
    RETURNING seq::text AS seq
  `.execute(db.executor);
  return { sequence: Number(row.rows[0]!.seq) };
}
