import type { PlatformDatabase, PlatformDB } from '../db.js';
import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import { z } from 'zod/v4';
import {
  applyAttentionAction, attentionItemKey, AttentionItemRefSchema, AttentionStateSchema, ATTENTION_MAX_PAGE,
  type AttentionCountsOutputSchema, type AttentionItemRef, type AttentionListInputSchema, type AttentionSetInputSchema,
  type AttentionState,
} from '@matrix-os/contracts/studio';

/** Items per owner; a set that would create one more answers `invalid`. */
export const STUDIO_ATTENTION_MAX_ITEMS = 20_000;
/** Undo events kept per owner (the newest), and for at most this long. */
export const STUDIO_ATTENTION_EVENT_LIMIT = 2000;
export const STUDIO_ATTENTION_EVENT_TTL_MS = 30 * 86_400_000;
const COUNT_SCOPES_LIMIT = 500;
const WRITE_ATTEMPTS = 3;

// The owner session authenticates the account but has no native installation,
// pane birth, or saved SSH enrollment proof. Historic rows remain exportable.
const OWNER_SHELF_KINDS: readonly AttentionItemRef['kind'][] = ['chat', 'terminal', 'agent'];
const ownerShelfItem = sql<boolean>`item->>'kind' IN (${sql.join(OWNER_SHELF_KINDS)})`;

function supportsOwnerShelf(item: AttentionItemRef): boolean {
  return OWNER_SHELF_KINDS.includes(item.kind);
}

export interface StudioAttentionItemsTable {
  owner: string;
  item_key: string;
  item: unknown;
  snoozed_at: Date | null;
  snoozed_until: Date | null;
  snooze_until_reply: boolean;
  settled_at: Date | null;
  settle_reason: string | null;
  archived_at: Date | null;
  scopes: string[];
  revision: number;
  updated_at: Date;
}
export interface StudioAttentionEventsTable {
  id: string;
  owner: string;
  item_key: string;
  before: unknown;
  after_revision: number;
  created_at: Date;
}
export interface StudioAttentionDatabase {
  studio_attention_items: StudioAttentionItemsTable;
  studio_attention_events: StudioAttentionEventsTable;
}

type Db = Kysely<PlatformDatabase>;
type Trx = PlatformDB['executor'];
type Row = Selectable<StudioAttentionItemsTable>;
type SetInput = z.infer<typeof AttentionSetInputSchema>;
type ListInput = z.infer<typeof AttentionListInputSchema>;
export type StudioAttentionCounts = z.infer<typeof AttentionCountsOutputSchema>;

export type StudioAttentionWrite =
  | { status: 'committed'; state: AttentionState; eventId: string | null }
  | { status: 'invalid' };
export type StudioAttentionUndo =
  | { status: 'committed'; state: AttentionState; eventId: string }
  | { status: 'conflict' }
  | { status: 'not_found' };
export type StudioAttentionPage =
  | { status: 'ok'; states: AttentionState[]; nextCursor: string | null }
  | { status: 'invalid' };

/** A concurrent first write to the same item won the insert; the whole transaction runs again. */
class LostInsertRace extends Error {}

const iso = (value: Date | string | null): string | null => (value === null ? null : new Date(value).toISOString());
const date = (value: string | null): Date | null => (value === null ? null : new Date(value));

function toState(row: Row): AttentionState | null {
  const item = AttentionItemRefSchema.safeParse(row.item);
  if (!item.success) {
    console.warn('[studio-attention] skipped a stored item that no longer validates');
    return null;
  }
  return {
    item: item.data,
    snoozedAt: iso(row.snoozed_at),
    snoozedUntil: iso(row.snoozed_until),
    snooze: row.snooze_until_reply ? 'until-reply' : null,
    settledAt: iso(row.settled_at),
    settleReason: AttentionStateSchema.shape.settleReason.parse(row.settle_reason),
    archivedAt: iso(row.archived_at),
    scopes: [...row.scopes],
    revision: row.revision,
    updatedAt: iso(row.updated_at)!,
  };
}

function columns(state: AttentionState) {
  return {
    snoozed_at: date(state.snoozedAt),
    snoozed_until: date(state.snoozedUntil),
    snooze_until_reply: state.snooze === 'until-reply',
    settled_at: date(state.settledAt),
    settle_reason: state.settleReason,
    archived_at: date(state.archivedAt),
    scopes: state.scopes,
  };
}

function defaultState(item: AttentionItemRef, revision: number, updatedAt: string): AttentionState {
  return {
    item, snoozedAt: null, snoozedUntil: null, snooze: null, settledAt: null, settleReason: null,
    archivedAt: null, scopes: [], revision, updatedAt,
  };
}

// Keyset cursors: base64url JSON of the last row's sort key.
const TimeKeyCursor = z.tuple([z.iso.datetime({ offset: true }), z.string().min(1).max(600)]);
const SnoozeCursor = z.tuple([z.boolean(), z.union([z.iso.datetime({ offset: true }), z.literal('infinity')]), z.string().min(1).max(600)]);
const encodeCursor = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
function decodeCursor(cursor: string): unknown {
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
}

/**
 * Attention shelves store (Hamed 14:3x). The owner is always the caller-resolved Clerk user id and every statement
 * filters on it. `set` and `undo` run in one transaction: lock the item row, apply the contract's write rule,
 * write it guarded by revision, record the before-state for undo, and prune that owner's events. No-ops write
 * nothing. `onCommitted` runs only after commit.
 */
export function createStudioAttentionRepository(db: Db, options: {
  now?: () => Date;
  maxItems?: number;
  eventLimit?: number;
  onCommitted?: (owner: string, item: AttentionItemRef, revision: number) => void;
  withOwnerWrite?: <T>(owner: string, write: (trx: Trx) => Promise<T>) => Promise<T>;
} = {}) {
  const now = options.now ?? (() => new Date());
  const maxItems = options.maxItems ?? STUDIO_ATTENTION_MAX_ITEMS;
  const eventLimit = options.eventLimit ?? STUDIO_ATTENTION_EVENT_LIMIT;
  const withOwnerWrite = options.withOwnerWrite
    ?? (<T>(_owner: string, write: (trx: Trx) => Promise<T>) => db.transaction().execute(write));

  function notify(owner: string, state: AttentionState): void {
    try {
      options.onCommitted?.(owner, state.item, state.revision);
    } catch (err: unknown) {
      console.warn('[studio-attention] post-commit notify failed', err instanceof Error ? err.name : 'UnknownError');
    }
  }

  async function record(trx: Trx, owner: string, itemKey: string, before: AttentionState | null, afterRevision: number, at: Date): Promise<string> {
    const id = randomUUID();
    await trx.insertInto('studio_attention_events')
      .values({ id, owner, item_key: itemKey, before: before ? JSON.stringify(before) : null, after_revision: afterRevision, created_at: at })
      .execute();
    const cutoff = new Date(at.getTime() - STUDIO_ATTENTION_EVENT_TTL_MS);
    await sql`DELETE FROM studio_attention_events WHERE owner = ${owner} AND id <> ${id}::uuid AND (
      created_at < ${cutoff} OR id IN (SELECT id FROM studio_attention_events WHERE owner = ${owner} AND id <> ${id}::uuid
        ORDER BY created_at DESC, id DESC OFFSET ${eventLimit - 1}))`.execute(trx);
    return id;
  }

  /** Writes `next` over `row` (or creates it) inside `trx`; throws LostInsertRace when a concurrent insert won. */
  async function write(trx: Trx, owner: string, itemKey: string, row: Row | undefined, next: AttentionState, at: Date): Promise<AttentionState> {
    const values = { ...columns(next), updated_at: at };
    const written = row
      ? await trx.updateTable('studio_attention_items').set({ ...values, revision: next.revision })
        .where('owner', '=', owner).where('item_key', '=', itemKey).where('revision', '=', row.revision)
        .returningAll().executeTakeFirst()
      : await trx.insertInto('studio_attention_items')
        .values({ owner, item_key: itemKey, item: JSON.stringify(next.item), ...values, revision: next.revision })
        .onConflict((oc) => oc.columns(['owner', 'item_key']).doNothing()).returningAll().executeTakeFirst();
    if (!written) throw new LostInsertRace();
    const state = toState(written);
    if (!state) throw new Error('stored item failed validation after write');
    return state;
  }

  /**
   * The owner-wide bounds (item cap, undo-event limit and pruning) need one writer per owner at a time: a per-item
   * row lock does not stop two writers on different items from both counting the old rows (WS-15). Taken first in
   * every write transaction, before any read; the row lock comes second, so the order is always owner then item.
   * The key namespace is this module's own (`studio-attention-owner:`), apart from every other advisory lock.
   */
  async function lockOwner(trx: Trx, owner: string): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`studio-attention-owner:${owner}`}, 0))`.execute(trx);
  }

  async function lockRow(trx: Trx, owner: string, itemKey: string): Promise<Row | undefined> {
    return trx.selectFrom('studio_attention_items').selectAll()
      .where('owner', '=', owner).where('item_key', '=', itemKey).forUpdate().executeTakeFirst();
  }

  async function retrying<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await work();
      } catch (err: unknown) {
        if (!(err instanceof LostInsertRace) || attempt >= WRITE_ATTEMPTS) throw err;
      }
    }
  }

  async function set(owner: string, input: SetInput): Promise<StudioAttentionWrite> {
    if (!supportsOwnerShelf(input.item)) return { status: 'invalid' };
    const itemKey = attentionItemKey(input.item);
    const result = await retrying(() => withOwnerWrite(owner, async (trx): Promise<StudioAttentionWrite> => {
      await lockOwner(trx, owner);
      const at = now();
      const row = await lockRow(trx, owner, itemKey);
      const current = row ? toState(row) : null;
      if (row && !current) return { status: 'invalid' };
      const applied = applyAttentionAction(current, input.action, {
        item: input.item, now: at.toISOString(), ...(input.scopes ? { scopes: input.scopes } : {}),
      });
      if (!applied.ok) return { status: 'invalid' };
      if (!applied.changed) return { status: 'committed', state: applied.state, eventId: null };
      if (!row) {
        const counted = await trx.selectFrom('studio_attention_items').select((eb) => eb.fn.countAll<string>().as('n'))
          .where('owner', '=', owner).executeTakeFirst();
        if (Number(counted?.n ?? 0) >= maxItems) return { status: 'invalid' };
      }
      const state = await write(trx, owner, itemKey, row, applied.state, at);
      const eventId = await record(trx, owner, itemKey, current, state.revision, at);
      return { status: 'committed', state, eventId };
    }));
    if (result.status === 'committed' && result.eventId) notify(owner, result.state);
    return result;
  }

  async function undo(owner: string, eventId: string): Promise<StudioAttentionUndo> {
    const result = await withOwnerWrite(owner, async (trx): Promise<StudioAttentionUndo> => {
      await lockOwner(trx, owner);
      // An event older than the retention window is gone for undo even before a sweep or a later write removes it.
      const cutoff = new Date(now().getTime() - STUDIO_ATTENTION_EVENT_TTL_MS);
      const event = await trx.selectFrom('studio_attention_events').selectAll()
        .where('id', '=', eventId).where('owner', '=', owner).where('created_at', '>=', cutoff).executeTakeFirst();
      if (!event) return { status: 'not_found' };
      const row = await lockRow(trx, owner, event.item_key);
      const current = row ? toState(row) : null;
      if (!row || !current || !supportsOwnerShelf(current.item)) return { status: 'not_found' };
      if (row.revision !== event.after_revision) return { status: 'conflict' };
      const before = event.before === null ? null : AttentionStateSchema.safeParse(event.before);
      if (before && !before.success) return { status: 'not_found' };
      const at = now();
      const restored: AttentionState = {
        ...(before?.data ?? defaultState(current.item, 0, at.toISOString())),
        item: current.item, revision: row.revision + 1, updatedAt: at.toISOString(),
      };
      const state = await write(trx, owner, event.item_key, row, restored, at);
      const id = await record(trx, owner, event.item_key, current, state.revision, at);
      return { status: 'committed', state, eventId: id };
    });
    if (result.status === 'committed') notify(owner, result.state);
    return result;
  }

  async function get(owner: string, items: readonly AttentionItemRef[]): Promise<AttentionState[]> {
    const keys = [...new Set(items.filter(supportsOwnerShelf).map(attentionItemKey))];
    if (keys.length === 0) return [];
    const rows = await db.selectFrom('studio_attention_items').selectAll()
      .where('owner', '=', owner).where(ownerShelfItem).where('item_key', 'in', keys).orderBy('item_key').execute();
    return rows.map(toState).filter((state): state is AttentionState => state !== null);
  }

  async function list(owner: string, input: ListInput): Promise<StudioAttentionPage> {
    const limit = Math.min(input.limit ?? 50, ATTENTION_MAX_PAGE);
    const decoded = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
    let query = db.selectFrom('studio_attention_items').selectAll().where('owner', '=', owner).where(ownerShelfItem);
    if (input.scope) query = query.where(sql<boolean>`${input.scope} = ANY(scopes)`);
    let keyOf: (row: Row) => unknown;
    if (input.shelf === 'snoozed') {
      query = query.where('snoozed_at', 'is not', null).where('archived_at', 'is', null);
      if (input.since) query = query.where('snoozed_at', '>=', new Date(input.since));
      if (input.cursor !== undefined) {
        const cursor = SnoozeCursor.safeParse(decoded);
        if (!cursor.success) return { status: 'invalid' };
        const [reply, until, key] = cursor.data;
        query = query.where(sql<boolean>`(snooze_until_reply, coalesce(snoozed_until, 'infinity'::timestamptz), item_key)
          > (${reply}, ${until}::timestamptz, ${key})`);
      }
      query = query.orderBy('snooze_until_reply', 'asc').orderBy(sql`coalesce(snoozed_until, 'infinity'::timestamptz)`, 'asc').orderBy('item_key', 'asc');
      keyOf = (row) => [row.snooze_until_reply, row.snoozed_until ? iso(row.snoozed_until) : 'infinity', row.item_key];
    } else {
      const column = input.shelf === 'settled' ? 'settled_at' : 'archived_at';
      query = query.where(column, 'is not', null);
      if (input.shelf === 'settled') query = query.where('archived_at', 'is', null);
      if (input.since) query = query.where(column, '>=', new Date(input.since));
      if (input.cursor !== undefined) {
        const cursor = TimeKeyCursor.safeParse(decoded);
        if (!cursor.success) return { status: 'invalid' };
        const [time, key] = cursor.data;
        query = query.where(sql<boolean>`(${sql.ref(column)}, item_key) < (${new Date(time)}, ${key})`);
      }
      query = query.orderBy(column, 'desc').orderBy('item_key', 'desc');
      keyOf = (row) => [iso(row[column]), row.item_key];
    }
    const rows = await query.limit(limit + 1).execute();
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      status: 'ok',
      states: page.map(toState).filter((state): state is AttentionState => state !== null),
      nextCursor: rows.length > limit && last ? encodeCursor(keyOf(last)) : null,
    };
  }

  async function counts(owner: string): Promise<StudioAttentionCounts> {
    // One statement keeps both projections on the same MVCC snapshot.
    const result = await sql<{
      archived_scopes: Record<string, number>;
      archived_total: number;
      snoozed_total: number;
    }>`
      WITH visible_items AS (
        SELECT item_key, scopes, archived_at, snoozed_at, snoozed_until, snooze_until_reply
        FROM studio_attention_items WHERE owner = ${owner} AND ${ownerShelfItem}
      ), scoped AS (
        SELECT s AS scope, count(DISTINCT item_key)::int AS n
        FROM visible_items, unnest(scopes) AS s
        WHERE archived_at IS NOT NULL GROUP BY s ORDER BY n DESC, s LIMIT ${COUNT_SCOPES_LIMIT}
      )
      SELECT
        (SELECT coalesce(jsonb_object_agg(scope, n), '{}'::jsonb) FROM scoped) AS archived_scopes,
        count(*) FILTER (WHERE archived_at IS NOT NULL)::int AS archived_total,
        count(*) FILTER (WHERE archived_at IS NULL AND snoozed_at IS NOT NULL
          AND (snooze_until_reply OR snoozed_until > ${now()}))::int AS snoozed_total
      FROM visible_items
    `.execute(db);
    const totals = result.rows[0];
    return {
      archived: totals?.archived_scopes ?? {},
      archivedTotal: totals?.archived_total ?? 0,
      snoozedTotal: totals?.snoozed_total ?? 0,
    };
  }

  /**
   * Physical retention for idle owners: removes undo events past the window across all owners, oldest first, at
   * most `batch` per call (a write prunes its own owner's events; this covers owners who stopped writing).
   */
  async function sweepExpiredEvents(input: { batch?: number } = {}): Promise<number> {
    const batch = Math.max(1, Math.min(input.batch ?? 1000, 10_000));
    const cutoff = new Date(now().getTime() - STUDIO_ATTENTION_EVENT_TTL_MS);
    const deleted = await sql<{ id: string }>`DELETE FROM studio_attention_events WHERE id IN (
      SELECT id FROM studio_attention_events WHERE created_at < ${cutoff} ORDER BY created_at LIMIT ${batch}) RETURNING id`.execute(db);
    return deleted.rows.length;
  }

  return { get, list, counts, set, undo, sweepExpiredEvents };
}

export type StudioAttentionRepository = ReturnType<typeof createStudioAttentionRepository>;
