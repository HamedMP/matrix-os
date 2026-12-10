import { sql, type Kysely } from 'kysely';
import {
  ComputerIdentityNamedRecordSchema, ComputerNameThemeSchema, DEFAULT_COMPUTER_NAME_THEME, MAX_COMPUTER_IDENTITIES,
  type ComputerIdentityChoice, type ComputerIdentityNamedRecord, type ComputerIdentityNamedSetInput,
  type ComputerNameThemeSetInput, type ComputerNameThemeState,
} from '@matrix-os/contracts/studio';

type ComputerIdentityRecord = ComputerIdentityNamedRecord;
type ComputerIdentitySetInput = ComputerIdentityNamedSetInput;

export interface ComputerIdentitiesTable {
  owner: string;
  computer_id: string;
  color: string | null;
  emoji: string | null;
  icon: string | null;
  revision: number;
  updated_at: Date;
  name: string | null;
}
export interface ComputerIdentitySettingsTable { owner: string; name_theme: string; revision: number; updated_at: Date }
export interface ComputerIdentityDatabase { computer_identities: ComputerIdentitiesTable; computer_identity_settings: ComputerIdentitySettingsTable }
export type ComputerNameThemeWrite = { status: 'committed'; state: ComputerNameThemeState } | { status: 'conflict' };

/** A stored theme row, or the default when there is none or it no longer validates. */
function toThemeState(row: { name_theme: string; revision: number } | undefined): ComputerNameThemeState {
  const theme = ComputerNameThemeSchema.safeParse(row?.name_theme);
  return row && theme.success ? { theme: theme.data, revision: row.revision } : { theme: DEFAULT_COMPUTER_NAME_THEME, revision: row?.revision ?? 0 };
}

export type ComputerIdentityWrite =
  | { status: 'committed'; state: ComputerIdentityRecord | { computerId: string; identity: null; name: null; revision: 0 } }
  | { status: 'conflict' }
  | { status: 'limit' };

type Row = Pick<ComputerIdentitiesTable, 'computer_id' | 'color' | 'emoji' | 'icon' | 'name' | 'revision'>;
const COLUMNS = ['computer_id', 'color', 'emoji', 'icon', 'name', 'revision'] as const;

/** A stored row as the contract shape, or null when it no longer validates (one bad row never blanks the list). */
function toRecord(row: Row): ComputerIdentityRecord | null {
  const identity = row.color === null ? null : row.icon !== null ? { color: row.color, icon: row.icon } : { color: row.color, emoji: row.emoji };
  const parsed = ComputerIdentityNamedRecordSchema.safeParse({ computerId: row.computer_id, identity, name: row.name, revision: row.revision });
  return parsed.success ? parsed.data : null;
}

function glyphColumns(identity: ComputerIdentityChoice | null) {
  if (identity === null) return { color: null, emoji: null, icon: null };
  return 'icon' in identity ? { color: identity.color, emoji: null, icon: identity.icon } : { color: identity.color, emoji: identity.emoji, icon: null };
}

/** The columns a write changes: only the fields it names (an omitted identity or name stays as stored). */
function changed(input: ComputerIdentitySetInput) {
  return { ...(input.identity !== undefined ? glyphColumns(input.identity) : {}), ...(input.name !== undefined ? { name: input.name } : {}) };
}

function committed(row: Row): ComputerIdentityWrite {
  const record = toRecord(row);
  if (!record) throw new Error('committed computer identity does not validate');
  return { status: 'committed', state: record };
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

  async function insertFirst(owner: string, input: ComputerIdentitySetInput): Promise<ComputerIdentityWrite> {
    const { computerId } = input;
    const values = { ...glyphColumns(input.identity ?? null), name: input.name ?? null };
    return db.transaction().execute(async (trx) => {
      // Serializes this owner's first choices so the count below stays exact; other owners never wait.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`computer_identities:${owner}`}, 0))`.execute(trx);
      const inserted = await sql<Row>`INSERT INTO computer_identities (owner, computer_id, color, emoji, icon, name, revision, updated_at)
        SELECT ${owner}, ${computerId}, ${values.color}, ${values.emoji}, ${values.icon}, ${values.name}, 1, ${now()}
        WHERE (SELECT count(*) FROM computer_identities WHERE owner = ${owner}) < ${MAX_COMPUTER_IDENTITIES}
        ON CONFLICT (owner, computer_id) DO NOTHING
        RETURNING computer_id, color, emoji, icon, name, revision`.execute(trx);
      const row = inserted.rows[0];
      if (row) return committed(row);
      // Nothing inserted: another writer got there first (conflict), or the owner is at the cap.
      const existing = await trx.selectFrom('computer_identities').select('revision')
        .where('owner', '=', owner).where('computer_id', '=', computerId).executeTakeFirst();
      return (existing ? { status: 'conflict' } : { status: 'limit' }) satisfies ComputerIdentityWrite;
    });
  }

  async function set(owner: string, input: ComputerIdentitySetInput): Promise<ComputerIdentityWrite> {
    const { computerId, baseRevision } = input;
    if (baseRevision === 0 && !input.identity && !input.name) {
      // Restoring defaults on a computer that never stored anything stores nothing; once a row exists, base 0 is stale.
      const existing = await db.selectFrom('computer_identities').select('revision')
        .where('owner', '=', owner).where('computer_id', '=', computerId).executeTakeFirst();
      return existing ? { status: 'conflict' } : { status: 'committed', state: { computerId, identity: null, name: null, revision: 0 } };
    }
    if (baseRevision === 0) return insertFirst(owner, input);
    // Only the named fields change; the revision only grows, so no later write can reuse one.
    const updated = await db.updateTable('computer_identities')
      .set({ ...changed(input), revision: sql<number>`revision + 1`, updated_at: now() })
      .where('owner', '=', owner).where('computer_id', '=', computerId).where('revision', '=', baseRevision)
      .returning(COLUMNS).executeTakeFirst();
    return updated ? committed(updated) : { status: 'conflict' };
  }

  async function getTheme(owner: string): Promise<ComputerNameThemeState> {
    return toThemeState(await db.selectFrom('computer_identity_settings').select(['name_theme', 'revision']).where('owner', '=', owner).executeTakeFirst());
  }

  /** Same revision rule as identities: first pick inserts revision 1 (ON CONFLICT DO NOTHING), later ones compare. */
  async function setTheme(owner: string, input: ComputerNameThemeSetInput): Promise<ComputerNameThemeWrite> {
    const written = input.baseRevision === 0
      ? await db.insertInto('computer_identity_settings').values({ owner, name_theme: input.theme, revision: 1, updated_at: now() })
        .onConflict((oc) => oc.column('owner').doNothing()).returning(['name_theme', 'revision']).executeTakeFirst()
      : await db.updateTable('computer_identity_settings').set({ name_theme: input.theme, revision: sql<number>`revision + 1`, updated_at: now() })
        .where('owner', '=', owner).where('revision', '=', input.baseRevision).returning(['name_theme', 'revision']).executeTakeFirst();
    return written ? { status: 'committed', state: toThemeState(written) } : { status: 'conflict' };
  }

  return { list, set, getTheme, setTheme };
}
export type ComputerIdentityRepository = ReturnType<typeof createComputerIdentityRepository>;
