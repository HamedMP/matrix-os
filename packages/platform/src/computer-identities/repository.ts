import { sql, type Kysely } from 'kysely';
import {
  ComputerIdentityRecordSchema, MAX_COMPUTER_IDENTITIES,
  type ComputerIdentityChoice, type ComputerIdentityRecord, type ComputerIdentitySetInput, type ComputerIdentitySetOutput,
} from '@matrix-os/contracts/studio';

export interface ComputerIdentitiesTable {
  owner: string;
  computer_id: string;
  color: string | null;
  emoji: string | null;
  icon: string | null;
  revision: number;
  updated_at: Date;
}
export interface ComputerIdentityDatabase { computer_identities: ComputerIdentitiesTable }

export type ComputerIdentityWrite =
  | { status: 'committed'; state: ComputerIdentitySetOutput }
  | { status: 'conflict' }
  | { status: 'limit' };

type Row = Pick<ComputerIdentitiesTable, 'computer_id' | 'color' | 'emoji' | 'icon' | 'revision'>;
const COLUMNS = ['computer_id', 'color', 'emoji', 'icon', 'revision'] as const;

/** A stored row as the contract shape, or null when it no longer validates (one bad row never blanks the list). */
function toRecord(row: Row): ComputerIdentityRecord | null {
  const identity = row.color === null ? null : row.icon !== null ? { color: row.color, icon: row.icon } : { color: row.color, emoji: row.emoji };
  const parsed = ComputerIdentityRecordSchema.safeParse({ computerId: row.computer_id, identity, revision: row.revision });
  return parsed.success ? parsed.data : null;
}

function columns(identity: ComputerIdentityChoice) {
  return 'icon' in identity ? { color: identity.color, emoji: null, icon: identity.icon } : { color: identity.color, emoji: identity.emoji, icon: null };
}

/**
 * Section 89 single writer. The owner is always the caller-resolved Clerk user id, never request data. The revision
 * is compared in the write itself: a first choice inserts revision 1 with `ON CONFLICT DO NOTHING` (and only while
 * the owner has fewer than MAX_COMPUTER_IDENTITIES rows), later choices `UPDATE … WHERE revision = baseRevision`, and
 * Auto `UPDATE … SET glyph = NULL … WHERE revision = baseRevision` (the row and its revision are kept, so a write read
 * before a reset can never land after it). Of two writers on the same revision exactly one commits. A first
 * choice holds a per-owner transaction lock while it counts and inserts, so racing first choices on different
 * computers cannot pass the cap.
 */
export function createComputerIdentityRepository(db: Kysely<ComputerIdentityDatabase>, options: { now?: () => Date } = {}) {
  const now = options.now ?? (() => new Date());

  async function list(owner: string): Promise<ComputerIdentityRecord[]> {
    const rows = await db.selectFrom('computer_identities').select(COLUMNS)
      .where('owner', '=', owner).orderBy('computer_id').limit(MAX_COMPUTER_IDENTITIES).execute();
    return rows.flatMap((row) => toRecord(row) ?? []);
  }

  async function insertFirst(owner: string, computerId: string, identity: ComputerIdentityChoice): Promise<ComputerIdentityWrite> {
    const values = columns(identity);
    return db.transaction().execute(async (trx) => {
      // Serializes this owner's first choices so the count below stays exact; other owners never wait.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`computer_identities:${owner}`}, 0))`.execute(trx);
      const inserted = await sql<Row>`INSERT INTO computer_identities (owner, computer_id, color, emoji, icon, revision, updated_at)
        SELECT ${owner}, ${computerId}, ${values.color}, ${values.emoji}, ${values.icon}, 1, ${now()}
        WHERE (SELECT count(*) FROM computer_identities WHERE owner = ${owner}) < ${MAX_COMPUTER_IDENTITIES}
        ON CONFLICT (owner, computer_id) DO NOTHING
        RETURNING computer_id, color, emoji, icon, revision`.execute(trx);
      const row = inserted.rows[0];
      if (row) return { status: 'committed', state: { computerId, identity, revision: row.revision } } satisfies ComputerIdentityWrite;
      // Nothing inserted: another writer got there first (conflict), or the owner is at the cap.
      const existing = await trx.selectFrom('computer_identities').select('revision')
        .where('owner', '=', owner).where('computer_id', '=', computerId).executeTakeFirst();
      return (existing ? { status: 'conflict' } : { status: 'limit' }) satisfies ComputerIdentityWrite;
    });
  }

  async function set(owner: string, input: ComputerIdentitySetInput): Promise<ComputerIdentityWrite> {
    const { computerId, identity, baseRevision } = input;
    if (identity === null && baseRevision === 0) {
      // Auto on a computer that never had a choice stores nothing; once a row exists, base 0 is stale.
      const existing = await db.selectFrom('computer_identities').select('revision')
        .where('owner', '=', owner).where('computer_id', '=', computerId).executeTakeFirst();
      return existing ? { status: 'conflict' } : { status: 'committed', state: { computerId, identity: null, revision: 0 } };
    }
    if (baseRevision === 0) return insertFirst(owner, computerId, identity!);
    // A choice or a kept reset (glyph null): the revision only grows, so no later write can reuse one.
    const values = identity === null ? { color: null, emoji: null, icon: null } : columns(identity);
    const updated = await db.updateTable('computer_identities')
      .set({ ...values, revision: sql<number>`revision + 1`, updated_at: now() })
      .where('owner', '=', owner).where('computer_id', '=', computerId).where('revision', '=', baseRevision)
      .returning('revision').executeTakeFirst();
    return updated ? { status: 'committed', state: { computerId, identity, revision: updated.revision } } : { status: 'conflict' };
  }

  return { list, set };
}
export type ComputerIdentityRepository = ReturnType<typeof createComputerIdentityRepository>;
