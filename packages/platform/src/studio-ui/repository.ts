import { sql, type Kysely } from 'kysely';
import {
  applyUiConfigPatch, defaultUiConfig, parseUiConfigFile,
  type UiConfig, type UiConfigPatchInput, type UiConfigSurface,
} from '@matrix-os/contracts/studio';
import type { StudioRailDatabase, StudioRailRepository } from '../studio-rail/repository.js';

export const STUDIO_UI_HISTORY_LIMIT = 50;

export interface StudioUiConfigTable {
  owner: string;
  surface: string;
  config: unknown;
  revision: number;
  updated_at: Date;
}
export interface StudioUiHistoryTable {
  owner: string;
  surface: string;
  revision: number;
  config: unknown;
  created_at: Date;
}
export interface StudioUiDatabase { studio_ui_config: StudioUiConfigTable; studio_ui_config_history: StudioUiHistoryTable }

export type StudioUiWrite<S extends UiConfigSurface = UiConfigSurface> =
  | { status: 'committed'; config: UiConfig<S> }
  | { status: 'conflict' }
  | { status: 'unavailable' }
  | { status: 'invalid'; detail: string };

type Db = Kysely<StudioUiDatabase & StudioRailDatabase>;

/**
 * Owner-global UI config (Hamed 14:0x, D66 for the rail). The owner is always the caller-resolved
 * Clerk user id. Every write is revision-guarded in the statement itself (insert at revision 1
 * `ON CONFLICT DO NOTHING`, then `UPDATE … WHERE revision = base`), so of two writers on one
 * revision exactly one commits. Each committed version is kept for undo, at most
 * STUDIO_UI_HISTORY_LIMIT per owner and surface. The rail is the D66 row Customize the rail
 * writes; its history lives here too.
 */
export function createStudioUiRepository(db: Db, options: {
  rail: Pick<StudioRailRepository, 'get' | 'set'>;
  now?: () => Date;
  onCommitted?: (owner: string, surface: UiConfigSurface, revision: number) => void;
}) {
  const now = options.now ?? (() => new Date());

  async function get<S extends UiConfigSurface>(owner: string, surface: S): Promise<UiConfig<S>> {
    if (surface === 'rail') {
      const prefs = await options.rail.get(owner);
      return { version: 1, revision: prefs.revision, order: prefs.order, hidden: prefs.hidden } as UiConfig<S>;
    }
    const row = await db.selectFrom('studio_ui_config').select(['config', 'revision'])
      .where('owner', '=', owner).where('surface', '=', surface).executeTakeFirst();
    if (!row) return defaultUiConfig(surface);
    // A stored value that no longer validates (an older schema) reads as defaults at its revision,
    // so the next write still lines up.
    const parsed = parseUiConfigFile(surface, { ...(row.config as object), revision: row.revision });
    return parsed.ok ? parsed.config : { ...defaultUiConfig(surface), revision: row.revision };
  }

  async function remember(connection: Db, owner: string, surface: UiConfigSurface, config: UiConfig): Promise<void> {
    await connection.insertInto('studio_ui_config_history')
      .values({ owner, surface, revision: config.revision, config: JSON.stringify(config), created_at: now() })
      .onConflict((oc) => oc.columns(['owner', 'surface', 'revision']).doNothing()).execute();
    await sql`DELETE FROM studio_ui_config_history WHERE owner = ${owner} AND surface = ${surface}
      AND revision < (SELECT min(revision) FROM (SELECT revision FROM studio_ui_config_history
        WHERE owner = ${owner} AND surface = ${surface} ORDER BY revision DESC LIMIT ${STUDIO_UI_HISTORY_LIMIT}) AS kept)`.execute(connection);
  }

  async function writeStored<S extends UiConfigSurface>(
    connection: Db, owner: string, surface: S, current: UiConfig<S>, next: UiConfig<S>,
  ): Promise<UiConfig<S> | null> {
    const { revision: _revision, ...stored } = next;
    void _revision;
    const values = { config: JSON.stringify(stored), updated_at: now() };
    const row = current.revision === 0
      ? await connection.insertInto('studio_ui_config').values({ owner, surface, ...values, revision: 1 })
        .onConflict((oc) => oc.columns(['owner', 'surface']).doNothing()).returning(['revision']).executeTakeFirst()
      : await connection.updateTable('studio_ui_config').set({ ...values, revision: sql<number>`revision + 1` })
        .where('owner', '=', owner).where('surface', '=', surface).where('revision', '=', current.revision)
        .returning(['revision']).executeTakeFirst();
    return row ? { ...next, revision: row.revision } : null;
  }

  /** Writes `next` (revision = current + 1) against `current.revision`. */
  async function write<S extends UiConfigSurface>(owner: string, surface: S, current: UiConfig<S>, next: UiConfig<S>): Promise<StudioUiWrite<S>> {
    let committed: UiConfig<S> | null = null;
    if (surface === 'rail') {
      const rail = next as UiConfig<'rail'>;
      const written = await options.rail.set(owner, { order: rail.order, hidden: rail.hidden, baseRevision: current.revision });
      if (written.status !== 'committed') return { status: 'conflict' };
      committed = { version: 1, revision: written.prefs.revision, order: written.prefs.order, hidden: written.prefs.hidden } as UiConfig<S>;
    } else if (surface === 'sidebar') {
      committed = await db.transaction().execute(async (transaction) => {
        const saved = await writeStored(transaction, owner, surface, current, next);
        if (!saved) return null;
        await remember(transaction, owner, surface, current);
        await remember(transaction, owner, surface, saved);
        return saved;
      });
    } else {
      committed = await writeStored(db, owner, surface, current, next);
    }
    if (!committed) return { status: 'conflict' };
    if (surface !== 'sidebar') {
      try {
        // The version before the change too, so undo works for a rail first written elsewhere.
        await remember(db, owner, surface, current);
        await remember(db, owner, surface, committed);
      } catch (err: unknown) {
        console.warn('[studio-ui] history write failed', err instanceof Error ? err.name : 'UnknownError');
      }
    }
    try {
      options.onCommitted?.(owner, surface, committed.revision);
    } catch (err: unknown) {
      console.warn('[studio-ui] post-commit notify failed', err instanceof Error ? err.name : 'UnknownError');
    }
    return { status: 'committed', config: committed };
  }

  return {
    get,

    async patch<S extends UiConfigSurface>(owner: string, surface: S, input: UiConfigPatchInput): Promise<StudioUiWrite<S>> {
      const current = await get(owner, surface);
      const applied = applyUiConfigPatch(surface, current, input);
      if (!applied.ok) return applied.reason === 'conflict' ? { status: 'conflict' } : { status: 'invalid', detail: applied.detail };
      return write(owner, surface, current, applied.config);
    },

    /** Restores the version before the latest change, as a new revision. */
    async undo<S extends UiConfigSurface>(owner: string, surface: S, input: { baseRevision: number }): Promise<StudioUiWrite<S>> {
      const current = await get(owner, surface);
      if (current.revision !== input.baseRevision) return { status: 'conflict' };
      const before = current.revision <= 1 ? null : await db.selectFrom('studio_ui_config_history').select('config')
        .where('owner', '=', owner).where('surface', '=', surface).where('revision', '=', current.revision - 1).executeTakeFirst();
      const parsed = before ? parseUiConfigFile(surface, before.config) : null;
      if (surface === 'sidebar' && current.revision > 1 && (!parsed?.ok || parsed.config.revision !== current.revision - 1)) {
        return { status: 'unavailable' };
      }
      const previous = parsed?.ok ? parsed.config : defaultUiConfig(surface);
      return write(owner, surface, current, { ...previous, revision: current.revision + 1 });
    },

    async reset<S extends UiConfigSurface>(owner: string, surface: S, input: { baseRevision: number }): Promise<StudioUiWrite<S>> {
      const current = await get(owner, surface);
      if (current.revision !== input.baseRevision) return { status: 'conflict' };
      return write(owner, surface, current, { ...defaultUiConfig(surface), revision: current.revision + 1 });
    },

    async historySize(owner: string, surface: UiConfigSurface): Promise<number> {
      const row = await db.selectFrom('studio_ui_config_history').select((eb) => eb.fn.countAll<number>().as('n'))
        .where('owner', '=', owner).where('surface', '=', surface).executeTakeFirst();
      return Number(row?.n ?? 0);
    },
  };
}

export type StudioUiRepository = ReturnType<typeof createStudioUiRepository>;
