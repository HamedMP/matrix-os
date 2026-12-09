import { sql, type Kysely } from 'kysely';
import {
  DEFAULT_STUDIO_RAIL_PREFS, normalizeStudioRailLists, StudioRailItemIdSchema, type StudioRailPrefsV1, type StudioRailSetInput,
} from '@matrix-os/contracts/studio';

export interface StudioRailPreferencesTable {
  owner: string;
  version: number;
  rail_order: string[];
  hidden: string[];
  revision: number;
  updated_at: Date;
}
export interface StudioRailDatabase { studio_rail_preferences: StudioRailPreferencesTable }

export type StudioRailWrite = { status: 'committed'; prefs: StudioRailPrefsV1 } | { status: 'conflict' };

/** Ids a stored row may carry; anything else is dropped on read so one bad value never blanks the rail. */
function readIds(ids: readonly string[]): string[] {
  return ids.filter((id) => StudioRailItemIdSchema.safeParse(id).success);
}

function toPrefs(row: Pick<StudioRailPreferencesTable, 'rail_order' | 'hidden' | 'revision'>): StudioRailPrefsV1 {
  const lists = normalizeStudioRailLists({ order: readIds(row.rail_order), hidden: readIds(row.hidden) });
  return { version: 1, ...lists, revision: row.revision };
}

/**
 * D66 single writer. The owner is always the caller-resolved Clerk user id, never request data.
 * The revision is compared in the write itself: the first write inserts revision 1 with
 * `ON CONFLICT DO NOTHING`, later writes `UPDATE … WHERE revision = baseRevision`, so of two
 * writers on the same revision exactly one commits. `onCommitted` runs after the statement
 * commits and never for a conflict.
 */
export function createStudioRailRepository(
  db: Kysely<StudioRailDatabase>,
  options: { now?: () => Date; onCommitted?: (owner: string, revision: number) => void } = {},
) {
  const now = options.now ?? (() => new Date());

  async function get(owner: string): Promise<StudioRailPrefsV1> {
    const row = await db.selectFrom('studio_rail_preferences').select(['rail_order', 'hidden', 'revision'])
      .where('owner', '=', owner).executeTakeFirst();
    return row ? toPrefs(row) : DEFAULT_STUDIO_RAIL_PREFS;
  }

  async function set(owner: string, input: StudioRailSetInput): Promise<StudioRailWrite> {
    const lists = normalizeStudioRailLists(input);
    const values = { rail_order: lists.order, hidden: lists.hidden, updated_at: now() };
    const written = input.baseRevision === 0
      ? await db.insertInto('studio_rail_preferences').values({ owner, version: 1, ...values, revision: 1 })
        .onConflict((oc) => oc.column('owner').doNothing()).returning(['rail_order', 'hidden', 'revision']).executeTakeFirst()
      : await db.updateTable('studio_rail_preferences').set({ ...values, revision: sql<number>`revision + 1` })
        .where('owner', '=', owner).where('revision', '=', input.baseRevision)
        .returning(['rail_order', 'hidden', 'revision']).executeTakeFirst();
    if (!written) return { status: 'conflict' };
    const prefs = toPrefs(written);
    try {
      options.onCommitted?.(owner, prefs.revision);
    } catch (err: unknown) {
      // The write is committed; a failed notification only delays other devices until their next read.
      console.warn('[studio-rail] post-commit notify failed', err instanceof Error ? err.name : 'UnknownError');
    }
    return { status: 'committed', prefs };
  }

  /** Account export (spec 2795): the owner's row, or null when they never customized the rail. */
  async function exportOwner(owner: string): Promise<StudioRailPrefsV1 | null> {
    const row = await db.selectFrom('studio_rail_preferences').select(['rail_order', 'hidden', 'revision'])
      .where('owner', '=', owner).executeTakeFirst();
    return row ? toPrefs(row) : null;
  }

  /** Account deletion. */
  async function eraseOwner(owner: string): Promise<void> {
    await db.deleteFrom('studio_rail_preferences').where('owner', '=', owner).execute();
  }

  return { get, set, exportOwner, eraseOwner };
}
export type StudioRailRepository = ReturnType<typeof createStudioRailRepository>;
