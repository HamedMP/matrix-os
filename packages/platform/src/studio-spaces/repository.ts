import type { PlatformDatabase } from '../db.js';
import { randomUUID } from 'node:crypto';
import { sql, type JSONColumnType, type Kysely, type Selectable, type Transaction } from 'kysely';
import {
  MAX_STUDIO_SPACE_MEMBERS, MAX_STUDIO_SPACES, StudioSpaceSchema, studioSpaceComputerKey, studioSpaceItemKey,
  type StudioSpace, type StudioSpaceCreateInput, type StudioSpaceDeleteInput, type StudioSpaceImportLegacyInput,
  type StudioSpaceItem, type StudioSpaceMapHerdrInput, type StudioSpaceMembership, type StudioSpaceSetMembershipInput,
  type StudioSpacePinInput, type StudioSpaceUpdateInput,
} from '@matrix-os/contracts/studio';

type Settings = Omit<StudioSpace, 'id' | 'revision' | 'updatedAt'>;
interface SpacesTable {
  owner: string;
  id: string;
  source_key: string;
  settings: JSONColumnType<Settings>;
  revision: number;
  updated_at: Date;
  deleted_at: Date | null;
}
interface MembersTable {
  owner: string;
  space_id: string;
  item_key: string;
  item: JSONColumnType<StudioSpaceItem>;
  present: boolean;
}
export interface StudioSpacesDatabase { studio_spaces: SpacesTable; studio_space_members: MembersTable }

type Tx = Transaction<PlatformDatabase>;
type Executor = Kysely<PlatformDatabase>;
type Reply<T> = { status: 'ok'; value: T } | { status: 'not_found' | 'conflict' | 'too_large' | 'invalid_request' };
const MAX_SPACE_IDENTITIES = 2_000;

function fromRow(row: Selectable<SpacesTable>): StudioSpace {
  return StudioSpaceSchema.parse({ ...row.settings, id: row.id, revision: row.revision, updatedAt: row.updated_at.toISOString() });
}

export function createStudioSpacesRepository(db: Executor, now = () => new Date()) {
  function lockOwner(trx: Executor, owner: string) {
    return sql`SELECT pg_advisory_xact_lock(hashtextextended(${`studio-spaces-owner:${owner}`}, 0))`.execute(trx);
  }

  function write<T>(owner: string, work: (trx: Tx) => Promise<T>): Promise<T> {
    return db.transaction().execute(async (trx) => {
      await lockOwner(trx, owner);
      return work(trx);
    });
  }

  async function missingMembers(trx: Tx, owner: string, id: string, items: readonly StudioSpaceItem[]) {
    const candidates = new Map(items.map((item) => [studioSpaceItemKey(item), item]));
    if (candidates.size === 0) return [];
    const existing = await trx.selectFrom('studio_space_members').select('item_key').where('owner', '=', owner)
      .where('space_id', '=', id).where('item_key', 'in', [...candidates.keys()]).execute();
    for (const { item_key } of existing) candidates.delete(item_key);
    return [...candidates].map(([item_key, item]) => ({ owner, space_id: id, item_key, item: JSON.stringify(item), present: true }));
  }

  function acceptsItem(settings: Settings, item: StudioSpaceItem): boolean {
    return settings.placement.kind === 'all' || studioSpaceComputerKey(settings.placement.computer) === studioSpaceComputerKey(item.computer);
  }

  async function canAddMembers(trx: Tx, owner: string, additional: number) {
    if (additional === 0) return true;
    const count = await trx.selectFrom('studio_space_members').select(sql<number>`count(*)::int`.as('total'))
      .where('owner', '=', owner).executeTakeFirstOrThrow();
    return count.total + additional <= MAX_STUDIO_SPACE_MEMBERS;
  }

  function create(owner: string, id: string, sourceKey: string, settings: Settings, items: readonly StudioSpaceItem[] = []): Promise<Reply<StudioSpace>> {
    return write(owner, async (trx) => {
      const existing = await trx.selectFrom('studio_spaces').selectAll().where('owner', '=', owner)
        .where('source_key', '=', sourceKey).executeTakeFirst();
      if (existing?.deleted_at) return { status: 'not_found' };
      const currentSettings = existing?.settings ?? settings;
      if (items.some((item) => !acceptsItem(currentSettings, item))) return { status: 'invalid_request' };
      const missing = await missingMembers(trx, owner, existing?.id ?? id, items);
      if (!await canAddMembers(trx, owner, missing.length)) return { status: 'too_large' };
      if (existing) {
        if (missing.length === 0) return { status: 'ok', value: fromRow(existing) };
        await trx.insertInto('studio_space_members').values(missing).onConflict((conflict) => conflict.doNothing()).execute();
        const row = await updateRow(trx, existing).returningAll().executeTakeFirstOrThrow();
        return { status: 'ok', value: fromRow(row) };
      }
      const count = await trx.selectFrom('studio_spaces').where('owner', '=', owner)
        .select(sql<number>`count(*) FILTER (WHERE deleted_at IS NULL)::int`.as('active'))
        .select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow();
      if (count.active >= MAX_STUDIO_SPACES || count.total >= MAX_SPACE_IDENTITIES) return { status: 'too_large' };
      const row = await trx.insertInto('studio_spaces').values({
        owner, id, source_key: sourceKey, settings: JSON.stringify(settings), revision: 1, updated_at: now(), deleted_at: null,
      }).onConflict((conflict) => conflict.doNothing()).returningAll().executeTakeFirst();
      if (!row) return { status: 'conflict' };
      if (missing.length > 0) await trx.insertInto('studio_space_members').values(missing).execute();
      return { status: 'ok', value: fromRow(row) };
    });
  }

  async function mutateInTransaction<T>(trx: Executor, owner: string, request: StudioSpaceDeleteInput,
    apply: (row: Selectable<SpacesTable>) => Promise<Reply<T>>): Promise<Reply<T>> {
    const row = await trx.selectFrom('studio_spaces').selectAll().where('owner', '=', owner)
      .where('id', '=', request.id).where('deleted_at', 'is', null).forUpdate().executeTakeFirst();
    if (!row) return { status: 'not_found' };
    if (row.revision !== request.baseRevision) return { status: 'conflict' };
    return apply(row);
  }

  function mutate<T>(owner: string, request: StudioSpaceDeleteInput,
    apply: (trx: Tx, row: Selectable<SpacesTable>) => Promise<Reply<T>>): Promise<Reply<T>> {
    return write(owner, (trx) => mutateInTransaction(trx, owner, request, (row) => apply(trx, row)));
  }

  const updateRow = (trx: Executor, row: Selectable<SpacesTable>) => trx.updateTable('studio_spaces')
    .set({ revision: sql<number>`revision + 1`, updated_at: now() })
    .where('owner', '=', row.owner).where('id', '=', row.id).where('revision', '=', row.revision);

  return {
    async list(owner: string): Promise<StudioSpace[]> {
      const rows = await db.selectFrom('studio_spaces').selectAll().where('owner', '=', owner).where('deleted_at', 'is', null)
        .orderBy('id').limit(MAX_STUDIO_SPACES).execute();
      return rows.map(fromRow);
    },
    async members(owner: string, items: readonly StudioSpaceItem[]): Promise<StudioSpaceMembership[]> {
      if (items.length === 0) return [];
      const rows = await db.selectFrom('studio_space_members').select(['space_id', 'item', 'present']).where('owner', '=', owner)
        .where('item_key', 'in', items.map(studioSpaceItemKey)).orderBy('space_id').orderBy('item_key').execute();
      return rows.map((row) => ({ spaceId: row.space_id, item: row.item, present: row.present }));
    },
    create(owner: string, input: StudioSpaceCreateInput) {
      return create(owner, input.requestId, `created:${input.requestId}`, {
        name: input.name, color: input.color ?? null, placement: input.placement ?? { kind: 'all' },
        linkedProject: input.linkedProject ?? null, pinned: false, source: { kind: 'created' },
      });
    },
    mapHerdr(owner: string, { source, name, color, pinned }: StudioSpaceMapHerdrInput) {
      return create(owner, randomUUID(), `herdr:${studioSpaceComputerKey(source.computer)}:${source.session}:${source.spaceId}`, {
        name, color: color ?? null, placement: { kind: 'computer', computer: source.computer }, linkedProject: null, pinned: pinned ?? false, source,
      });
    },
    importLegacy(owner: string, { source, name, color, placement, pinned, items }: StudioSpaceImportLegacyInput) {
      return create(owner, randomUUID(), `legacy:${source.deviceId}:${source.legacyId}`, {
        source, name, color, placement, linkedProject: null, pinned: pinned ?? false,
      }, items);
    },
    /** Main passes the existing account-deletion admission transaction. */
    async pin(trx: Executor, owner: string, { id, baseRevision, pinned }: StudioSpacePinInput): Promise<Reply<StudioSpace>> {
      if (!trx.isTransaction) throw new Error('Space pin requires an admitted transaction');
      await lockOwner(trx, owner);
      return mutateInTransaction(trx, owner, { id, baseRevision }, async (row) => {
        const updated = await updateRow(trx, row).set({ settings: JSON.stringify({ ...row.settings, pinned }) })
          .returningAll().executeTakeFirstOrThrow();
        return { status: 'ok', value: fromRow(updated) };
      });
    },
    update(owner: string, { id, baseRevision, ...settings }: StudioSpaceUpdateInput) {
      return mutate(owner, { id, baseRevision }, async (trx, row) => {
        const updated = await updateRow(trx, row).set({ settings: JSON.stringify({ ...row.settings, ...settings }) })
          .returningAll().executeTakeFirstOrThrow();
        return { status: 'ok', value: fromRow(updated) };
      });
    },
    delete(owner: string, request: StudioSpaceDeleteInput) {
      return mutate(owner, request, async (trx, row) => {
        await updateRow(trx, row).set({ deleted_at: now(), settings: '{}' }).executeTakeFirstOrThrow();
        await trx.deleteFrom('studio_space_members').where('owner', '=', owner).where('space_id', '=', request.id).execute();
        return { status: 'ok', value: { id: request.id } };
      });
    },
    setMembership(owner: string, request: StudioSpaceSetMembershipInput) {
      return mutate(owner, request, async (trx, row) => {
        if (!acceptsItem(row.settings, request.item)) return { status: 'invalid_request' };
        const itemKey = studioSpaceItemKey(request.item);
        const current = await trx.selectFrom('studio_space_members').select('present').where('owner', '=', owner)
          .where('space_id', '=', request.id).where('item_key', '=', itemKey).executeTakeFirst();
        if (current?.present === request.present) return { status: 'ok', value: fromRow(row) };
        if (!current && !await canAddMembers(trx, owner, 1)) return { status: 'too_large' };
        await trx.insertInto('studio_space_members').values({
          owner, space_id: request.id, item_key: itemKey, item: JSON.stringify(request.item), present: request.present,
        }).onConflict((conflict) => conflict.columns(['owner', 'space_id', 'item_key']).doUpdateSet({ present: request.present })).execute();
        const updated = await updateRow(trx, row).returningAll().executeTakeFirstOrThrow();
        return { status: 'ok', value: fromRow(updated) };
      });
    },
  };
}

export type StudioSpacesRepository = ReturnType<typeof createStudioSpacesRepository>;
