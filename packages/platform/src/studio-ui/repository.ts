import { sql, type Kysely } from 'kysely';
import {
  applySidebarUiConfigPatch, applyUiConfigPatch, defaultSidebarUiConfigV2, defaultUiConfig, parseSidebarUiConfig, parseUiConfigFile,
  preservesSidebarV2Fields, projectSidebarUiConfig,
  type SidebarUiConfigV2, type UiConfig, type UiConfigPatchInput, type UiConfigSurface,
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

type ConfigWrite<Config> =
  | { status: 'committed'; config: Config }
  | { status: 'conflict' }
  | { status: 'unavailable' }
  | { status: 'invalid'; detail: string };
export type StudioUiWrite<S extends UiConfigSurface = UiConfigSurface> = ConfigWrite<UiConfig<S>>;
export type SidebarUiWrite = ConfigWrite<SidebarUiConfigV2>;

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
  /** Leave disabled until the release rollback platform can read v2 rows and history. */
  enableSidebarV2Persistence?: () => boolean;
}) {
  const now = options.now ?? (() => new Date());

  async function get<S extends UiConfigSurface>(owner: string, surface: S): Promise<UiConfig<S>> {
    if (surface === 'sidebar') return projectSidebarUiConfig(await getSidebar(owner)) as UiConfig<S>;
    if (surface === 'rail') {
      const prefs = await options.rail.get(owner);
      return { version: 1, revision: prefs.revision, order: prefs.order, hidden: prefs.hidden } as UiConfig<S>;
    }
    const row = await readStored(owner, surface);
    if (!row) return defaultUiConfig(surface);
    // A stored value that no longer validates (an older schema) reads as defaults at its revision,
    // so the next write still lines up.
    const parsed = parseUiConfigFile(surface, { ...(row.config as object), revision: row.revision });
    return parsed.ok ? parsed.config : { ...defaultUiConfig(surface), revision: row.revision };
  }

  function readStored(owner: string, surface: UiConfigSurface) {
    return db.selectFrom('studio_ui_config').select(['config', 'revision'])
      .where('owner', '=', owner).where('surface', '=', surface).executeTakeFirst();
  }

  async function getSidebar(owner: string): Promise<SidebarUiConfigV2> {
    const row = await readStored(owner, 'sidebar');
    if (!row) return defaultSidebarUiConfigV2();
    const current = parseSidebarUiConfig({ ...(row.config as object), revision: row.revision });
    if (!current) throw new Error('Stored sidebar config is unreadable');
    return current;
  }

  type StoredConfig = UiConfig | SidebarUiConfigV2;
  async function remember(connection: Db, owner: string, surface: UiConfigSurface, config: StoredConfig): Promise<void> {
    await connection.insertInto('studio_ui_config_history')
      .values({ owner, surface, revision: config.revision, config: JSON.stringify(config), created_at: now() })
      .onConflict((oc) => oc.columns(['owner', 'surface', 'revision']).doNothing()).execute();
    await sql`DELETE FROM studio_ui_config_history WHERE owner = ${owner} AND surface = ${surface}
      AND revision < (SELECT min(revision) FROM (SELECT revision FROM studio_ui_config_history
        WHERE owner = ${owner} AND surface = ${surface} ORDER BY revision DESC LIMIT ${STUDIO_UI_HISTORY_LIMIT}) AS kept)`.execute(connection);
  }

  async function writeStored<Config extends StoredConfig>(
    connection: Db, owner: string, surface: UiConfigSurface, current: StoredConfig, next: Config,
  ): Promise<Config | null> {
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

  function notify(owner: string, surface: UiConfigSurface, revision: number): void {
    try {
      options.onCommitted?.(owner, surface, revision);
    } catch (err: unknown) {
      console.warn('[studio-ui] post-commit notify failed', err instanceof Error ? err.name : 'UnknownError');
    }
  }

  function sidebarForStorage(config: SidebarUiConfigV2): SidebarUiConfigV2 | UiConfig<'sidebar'> {
    const legacy = projectSidebarUiConfig(config);
    return preservesSidebarV2Fields(config, parseSidebarUiConfig(legacy)!) ? legacy : config;
  }

  async function writeSidebar(
    owner: string, current: SidebarUiConfigV2, next: SidebarUiConfigV2, version: 1 | 2,
  ): Promise<SidebarUiWrite> {
    const before = sidebarForStorage(current);
    const after = sidebarForStorage(next);
    if ((version === 2 || before.version === 2 || after.version === 2) && !options.enableSidebarV2Persistence?.()) {
      return { status: 'unavailable' };
    }
    const committed = await db.transaction().execute(async (transaction) => {
      const saved = await writeStored(transaction, owner, 'sidebar', before, after);
      if (!saved) return null;
      await remember(transaction, owner, 'sidebar', before);
      await remember(transaction, owner, 'sidebar', saved);
      return saved;
    });
    if (!committed) return { status: 'conflict' };
    notify(owner, 'sidebar', committed.revision);
    return { status: 'committed', config: { ...next, revision: committed.revision } };
  }

  function legacySidebarReply<S extends UiConfigSurface>(result: SidebarUiWrite): StudioUiWrite<S> {
    return result.status === 'committed'
      ? { status: 'committed', config: projectSidebarUiConfig(result.config) as UiConfig<S> }
      : result;
  }

  async function patchSidebar(owner: string, input: UiConfigPatchInput, version: 1 | 2): Promise<SidebarUiWrite> {
    const current = await getSidebar(owner);
    const applied = applySidebarUiConfigPatch(current, input, version);
    if (!applied.ok) return applied.reason === 'conflict' ? { status: 'conflict' } : { status: 'invalid', detail: applied.detail };
    return writeSidebar(owner, current, applied.config, version);
  }

  function history(owner: string, surface: UiConfigSurface, revision: number) {
    return db.selectFrom('studio_ui_config_history').select('config')
      .where('owner', '=', owner).where('surface', '=', surface).where('revision', '=', revision).executeTakeFirst();
  }

  async function restoreSidebar(owner: string, input: { baseRevision: number }, version: 1 | 2, undo: boolean): Promise<SidebarUiWrite> {
    const current = await getSidebar(owner);
    if (current.revision !== input.baseRevision) return { status: 'conflict' };
    let target = defaultSidebarUiConfigV2();
    if (undo && current.revision > 1) {
      const before = await history(owner, 'sidebar', current.revision - 1);
      const previous = parseSidebarUiConfig(before?.config);
      if (!previous || previous.revision !== current.revision - 1) return { status: 'unavailable' };
      target = previous;
    }
    if (version === 1 && !preservesSidebarV2Fields(current, target)) {
      return { status: 'invalid', detail: 'Legacy change would overwrite version 2 sidebar fields' };
    }
    return writeSidebar(owner, current, { ...target, revision: current.revision + 1 }, version);
  }

  /** Writes `next` (revision = current + 1) against `current.revision`. */
  async function write<S extends UiConfigSurface>(owner: string, surface: S, current: UiConfig<S>, next: UiConfig<S>): Promise<StudioUiWrite<S>> {
    let committed: UiConfig<S> | null = null;
    if (surface === 'rail') {
      const rail = next as UiConfig<'rail'>;
      const written = await options.rail.set(owner, { order: rail.order, hidden: rail.hidden, baseRevision: current.revision });
      if (written.status !== 'committed') return { status: 'conflict' };
      committed = { version: 1, revision: written.prefs.revision, order: written.prefs.order, hidden: written.prefs.hidden } as UiConfig<S>;
    } else {
      committed = await writeStored(db, owner, surface, current, next);
    }
    if (!committed) return { status: 'conflict' };
    try {
      // The version before the change too, so undo works for a rail first written elsewhere.
      await remember(db, owner, surface, current);
      await remember(db, owner, surface, committed);
    } catch (err: unknown) {
      console.warn('[studio-ui] history write failed', err instanceof Error ? err.name : 'UnknownError');
    }
    notify(owner, surface, committed.revision);
    return { status: 'committed', config: committed };
  }

  return {
    get,
    getSidebar,
    patchSidebar,
    undoSidebar: (owner: string, input: { baseRevision: number }, version: 1 | 2) => restoreSidebar(owner, input, version, true),
    resetSidebar: (owner: string, input: { baseRevision: number }, version: 1 | 2) => restoreSidebar(owner, input, version, false),

    async patch<S extends UiConfigSurface>(owner: string, surface: S, input: UiConfigPatchInput): Promise<StudioUiWrite<S>> {
      if (surface === 'sidebar') return legacySidebarReply(await patchSidebar(owner, input, 1));
      const current = await get(owner, surface);
      const applied = applyUiConfigPatch(surface, current, input);
      if (!applied.ok) return applied.reason === 'conflict' ? { status: 'conflict' } : { status: 'invalid', detail: applied.detail };
      return write(owner, surface, current, applied.config);
    },

    /** Restores the version before the latest change, as a new revision. */
    async undo<S extends UiConfigSurface>(owner: string, surface: S, input: { baseRevision: number }): Promise<StudioUiWrite<S>> {
      if (surface === 'sidebar') return legacySidebarReply(await restoreSidebar(owner, input, 1, true));
      const current = await get(owner, surface);
      if (current.revision !== input.baseRevision) return { status: 'conflict' };
      const before = current.revision <= 1 ? null : await history(owner, surface, current.revision - 1);
      const parsed = before ? parseUiConfigFile(surface, before.config) : null;
      const previous = parsed?.ok ? parsed.config : defaultUiConfig(surface);
      return write(owner, surface, current, { ...previous, revision: current.revision + 1 });
    },

    async reset<S extends UiConfigSurface>(owner: string, surface: S, input: { baseRevision: number }): Promise<StudioUiWrite<S>> {
      if (surface === 'sidebar') return legacySidebarReply(await restoreSidebar(owner, input, 1, false));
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
