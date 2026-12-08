import { createHash, randomUUID } from "node:crypto";
import { sql, type Kysely, type RawBuilder, type Transaction } from "kysely";
import {
  MEMORY_MAX_ACTIVE, MEMORY_MAX_PINNED, MEMORY_MAX_SUPPRESSIONS, MEMORY_MAX_USAGES_PER_ITEM, MemoryForgetSchema,
  MemoryIdSchema, MemoryItemSchema, MemoryListQuerySchema, MemoryPatchSchema, MemoryRememberSchema, MemorySourceSchema,
  type MemoryForget, type MemoryItem, type MemoryListQuery, type MemoryListResponse, type MemoryPatch, type MemoryRemember,
  type MemorySettings, type MemoryUsage,
} from "@matrix-os/contracts";
import { MemoryConflictError, MemoryLimitError, MemoryNotFoundError, MemoryNotStoredError } from "./errors.js";

export interface MemoryOwner { type: "personal" | "organization"; ownerId: string }
type MemoryVisibility = { excludePrivate: boolean; projectId?: string };
type RememberResult = { item: MemoryItem; created: boolean };
type ScopedRememberResult = RememberResult | { item: null; created: false };

function visibleMemory(consumer: MemoryVisibility): RawBuilder<unknown> {
  const project = consumer.projectId ? sql`(scope <> 'project' OR scope_ref = ${consumer.projectId})` : sql`scope <> 'project'`;
  return sql`${project} ${consumer.excludePrivate ? sql`AND scope <> 'private'` : sql``}`;
}

/** A second live memory already holds this text. */
export class MemoryDuplicateError extends Error {
  constructor() { super("Duplicate memory"); this.name = "MemoryDuplicateError"; }
}

interface MemoryRow {
  id: string; kind: string; content: string; scope: string; scope_ref: string | null; source: unknown; state: string;
  pinned: boolean; revision: string | number; use_count: string | number; last_used_at: string | Date | null;
  created_at: string | Date; updated_at: string | Date;
}

const COLUMNS = sql`id, kind, content, scope, scope_ref, source, state, pinned, revision, use_count, last_used_at, created_at, updated_at`;
const iso = (value: string | Date) => new Date(value).toISOString();

/** Normalized so "Prefers TypeScript" and " prefers  typescript " are one memory and one suppression. */
export function memoryContentHash(content: string): string {
  return createHash("sha256").update(content.trim().toLowerCase().replace(/\s+/g, " ")).digest("hex");
}

function parseSource(value: unknown) {
  const parsed = MemorySourceSchema.safeParse(typeof value === "string" ? JSON.parse(value) : value);
  return parsed.success ? parsed.data : { kind: "chat" as const, label: "a chat" };
}

function toItem(row: MemoryRow): MemoryItem {
  return MemoryItemSchema.parse({
    id: row.id, kind: row.kind, content: row.content, scope: row.scope,
    ...(row.scope_ref ? { scopeRef: row.scope_ref } : {}),
    source: parseSource(row.source), state: row.state, pinned: row.pinned,
    revision: Number(row.revision), useCount: Number(row.use_count),
    ...(row.last_used_at ? { lastUsedAt: iso(row.last_used_at) } : {}),
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
  });
}

interface Cursor { p: boolean; u: string; i: string }
/** `u` is the database timestamp to the microsecond; a Date would cut it to milliseconds and skip rows. */
function encodeCursor(item: MemoryItem, exactUpdatedAt: string): string {
  return Buffer.from(JSON.stringify({ p: item.pinned, u: exactUpdatedAt, i: item.id } satisfies Cursor)).toString("base64url");
}
const EXACT_UPDATED = sql`to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_exact`;
function decodeCursor(value: string): Cursor {
  const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<Cursor>;
  if (typeof parsed.p !== "boolean" || typeof parsed.u !== "string" || typeof parsed.i !== "string"
    || Number.isNaN(Date.parse(parsed.u)) || !MemoryIdSchema.safeParse(parsed.i).success) {
    throw Object.assign(new Error("Invalid cursor"), { issues: [] });
  }
  return parsed as Cursor;
}

const WORK = sql`(scope = 'project' OR kind = 'instruction')`;
function tabFilter(tab: string): RawBuilder<unknown> {
  switch (tab) {
    case "pinned": return sql`AND pinned`;
    case "work": return sql`AND ${WORK}`;
    case "about_you": return sql`AND NOT ${WORK}`;
    default: return sql``;
  }
}
function searchFilter(q: string | undefined): RawBuilder<unknown> {
  if (!q) return sql``;
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return sql`AND (content_tsv @@ plainto_tsquery('simple', ${q}) OR content ILIKE ${pattern})`;
}

/**
 * Owner-scoped Matrix memory in the gateway's Postgres (spec 2783 C1). Every multi-row change is one transaction;
 * optimistic concurrency is enforced in the UPDATE (`WHERE revision = :base`), never by a pre-read.
 */
export class MemoryRepository {
  constructor(private readonly db: Kysely<unknown>) {}

  private where(owner: MemoryOwner) { return sql`owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`; }

  /** Serializes one owner's writes that check Pause or the pinned and active caps (check-then-write is otherwise racy). */
  private async lockOwner(tx: Transaction<unknown>, owner: MemoryOwner) {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`memory:${owner.type}:${owner.ownerId}`}))`.execute(tx);
  }

  /**
   * Consumer recall (chat context, kernel, rabbits): scope is filtered in SQL before the limit, so other projects'
   * newer memories never crowd out eligible ones. Private memories never reach shared chats or rabbits.
   */
  async listForConsumer(owner: MemoryOwner, consumer: MemoryVisibility & { q?: string }, limit: number): Promise<MemoryItem[]> {
    const rows = await sql<MemoryRow>`SELECT ${COLUMNS} FROM memory_items
      WHERE ${this.where(owner)} AND state = 'active' AND ${visibleMemory(consumer)}
        ${searchFilter(consumer.q)}
      ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ${Math.min(100, Math.max(1, limit))}`.execute(this.db);
    return rows.rows.map(toItem);
  }

  async list(owner: MemoryOwner, queryInput: MemoryListQuery): Promise<MemoryListResponse> {
    const query = MemoryListQuerySchema.parse(queryInput);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const after = cursor
      ? sql`AND (pinned, updated_at, id) < (${cursor.p}, ${cursor.u}::timestamptz, ${cursor.i})`
      : sql``;
    const stateFilter = query.includeSuggested ? sql`state IN ('active', 'suggested')` : sql`state = ${query.state}`;
    const sourceFilter = query.sourceRef ? sql`AND source->>'ref' = ${query.sourceRef}` : sql``;
    const rows = await sql<MemoryRow & { updated_exact: string }>`SELECT ${COLUMNS}, ${EXACT_UPDATED} FROM memory_items
      WHERE ${this.where(owner)} AND ${stateFilter} ${sourceFilter} ${tabFilter(query.tab)} ${searchFilter(query.q)} ${after}
      ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ${query.limit + 1}`.execute(this.db);
    const items = rows.rows.slice(0, query.limit).map(toItem);
    const counts = await sql<{ all: string; pinned: string; work: string; suggested: string }>`SELECT
        count(*) FILTER (WHERE state = 'active')::text AS all,
        count(*) FILTER (WHERE state = 'active' AND pinned)::text AS pinned,
        count(*) FILTER (WHERE state = 'active' AND ${WORK})::text AS work,
        count(*) FILTER (WHERE state = 'suggested')::text AS suggested
      FROM memory_items WHERE ${this.where(owner)} AND state <> 'forgotten' ${searchFilter(query.q)}`.execute(this.db);
    const c = counts.rows[0] ?? { all: "0", pinned: "0", work: "0", suggested: "0" };
    const settings = await this.settings(owner);
    return {
      items,
      counts: { all: Number(c.all), pinned: Number(c.pinned), work: Number(c.work), about_you: Number(c.all) - Number(c.work) },
      suggestedCount: Number(c.suggested),
      ...(rows.rows.length > query.limit && items.length ? { nextCursor: encodeCursor(items.at(-1)!, rows.rows[query.limit - 1]!.updated_exact) } : {}),
      paused: settings.paused,
    };
  }

  async get(owner: MemoryOwner, idInput: string): Promise<MemoryItem> {
    const id = MemoryIdSchema.parse(idInput);
    const row = await sql<MemoryRow>`SELECT ${COLUMNS} FROM memory_items WHERE ${this.where(owner)} AND id = ${id} AND state <> 'forgotten'`.execute(this.db);
    if (!row.rows[0]) throw new MemoryNotFoundError();
    return toItem(row.rows[0]);
  }

  /**
   * Store a memory unless learning is paused or the text is suppressed. Idempotent by normalized content: the
   * same live text returns the existing item. At the 5,000 cap the oldest unpinned active memory is retired.
   */
  async remember(owner: MemoryOwner, input: MemoryRemember, executor?: Transaction<unknown>): Promise<RememberResult>;
  async remember(owner: MemoryOwner, input: MemoryRemember, executor: Transaction<unknown>, visibility: MemoryVisibility | undefined): Promise<ScopedRememberResult>;
  async remember(owner: MemoryOwner, input: MemoryRemember, executor?: Transaction<unknown>, visibility?: MemoryVisibility): Promise<ScopedRememberResult> {
    const value = MemoryRememberSchema.parse(input);
    const hash = memoryContentHash(value.content);
    const sameText = sql`${this.where(owner)} AND content_hash = ${hash} AND state <> 'forgotten'`;
    const duplicate = async (tx: Transaction<unknown>): Promise<ScopedRememberResult> => {
      const existing = await sql<MemoryRow>`SELECT ${COLUMNS} FROM memory_items WHERE ${sameText}
        ${visibility ? sql`AND ${visibleMemory(visibility)}` : sql``}`.execute(tx);
      if (existing.rows[0]) return { item: toItem(existing.rows[0]), created: false };
      if (visibility) return { item: null, created: false };
      throw new MemoryConflictError(0);
    };
    const work = async (tx: Transaction<unknown>): Promise<ScopedRememberResult> => {
      await this.lockOwner(tx, owner);
      if ((await this.settingsWithin(tx, owner)).paused) throw new MemoryNotStoredError("paused");
      const suppressed = await sql`SELECT 1 FROM memory_suppressions WHERE ${this.where(owner)} AND content_hash = ${hash}`.execute(tx);
      if (suppressed.rows.length) throw new MemoryNotStoredError("suppressed");
      if (value.pinned) {
        // A retried pinned remember of a stored text returns it rather than failing on the pin cap.
        const stored = await sql`SELECT 1 FROM memory_items WHERE ${sameText}`.execute(tx);
        if (stored.rows.length) return duplicate(tx);
        await this.assertPinnedRoom(tx, owner);
      }
      const inserted = await sql<MemoryRow>`INSERT INTO memory_items
          (id, owner_type, owner_id, kind, content, content_hash, scope, scope_ref, source, state, pinned)
        VALUES (${`umem_${randomUUID().replaceAll("-", "")}`}, ${owner.type}, ${owner.ownerId}, ${value.kind}, ${value.content}, ${hash},
          ${value.scope}, ${value.scopeRef ?? null}, ${JSON.stringify(value.source)}::jsonb, ${value.state}, ${value.pinned})
        ON CONFLICT (owner_type, owner_id, content_hash) WHERE state <> 'forgotten' DO NOTHING
        RETURNING ${COLUMNS}`.execute(tx);
      if (inserted.rows[0]) {
        await this.retireOverflow(tx, owner);
        return { item: toItem(inserted.rows[0]), created: true };
      }
      return duplicate(tx);
    };
    return executor ? work(executor) : this.db.transaction().execute(work);
  }

  private async assertPinnedRoom(tx: Transaction<unknown>, owner: MemoryOwner) {
    const pinned = await sql<{ count: string }>`SELECT count(*)::text AS count FROM memory_items
      WHERE ${this.where(owner)} AND pinned AND state <> 'forgotten'`.execute(tx);
    if (Number(pinned.rows[0]?.count) >= MEMORY_MAX_PINNED) throw new MemoryLimitError("pinned");
  }

  private async retireOverflow(tx: Transaction<unknown>, owner: MemoryOwner) {
    await sql`UPDATE memory_items SET state = 'forgotten', forgotten_at = now(), revision = revision + 1, updated_at = now()
      WHERE id IN (SELECT id FROM memory_items WHERE ${this.where(owner)} AND state = 'active' AND NOT pinned
        ORDER BY updated_at ASC, id ASC
        OFFSET 0 LIMIT GREATEST(0, (SELECT count(*) FROM memory_items WHERE ${this.where(owner)} AND state = 'active') - ${MEMORY_MAX_ACTIVE}))`.execute(tx);
  }

  async update(owner: MemoryOwner, idInput: string, patchInput: MemoryPatch): Promise<MemoryItem> {
    const id = MemoryIdSchema.parse(idInput);
    const patch = MemoryPatchSchema.parse(patchInput);
    return this.db.transaction().execute(async (tx) => {
      if (patch.pinned === true) { await this.lockOwner(tx, owner); await this.assertPinnedRoom(tx, owner); }
      const content = patch.content === undefined ? sql`content` : sql`${patch.content}`;
      const hash = patch.content === undefined ? sql`content_hash` : sql`${memoryContentHash(patch.content)}`;
      const scopeRef = patch.scopeRef === undefined ? sql`scope_ref` : sql`${patch.scopeRef}`;
      try {
        const updated = await sql<MemoryRow>`UPDATE memory_items SET content = ${content}, content_hash = ${hash},
            pinned = ${patch.pinned ?? sql`pinned`}, scope = ${patch.scope ?? sql`scope`}, scope_ref = ${scopeRef},
            left_private_at = CASE WHEN scope = 'private' AND ${patch.scope ?? sql`scope`} <> 'private' THEN now()
              ELSE left_private_at END,
            revision = revision + 1, updated_at = now()
          WHERE ${this.where(owner)} AND id = ${id} AND state <> 'forgotten' AND revision = ${patch.baseRevision}
          RETURNING ${COLUMNS}`.execute(tx);
        if (updated.rows[0]) return toItem(updated.rows[0]);
      } catch (error: unknown) {
        if (isUniqueViolation(error)) throw new MemoryDuplicateError();
        throw error;
      }
      throw await this.missOrConflict(tx, owner, id);
    });
  }

  private async missOrConflict(tx: Transaction<unknown>, owner: MemoryOwner, id: string): Promise<Error> {
    const current = await sql<{ revision: string }>`SELECT revision::text AS revision FROM memory_items
      WHERE ${this.where(owner)} AND id = ${id} AND state <> 'forgotten'`.execute(tx);
    return current.rows[0] ? new MemoryConflictError(Number(current.rows[0].revision)) : new MemoryNotFoundError();
  }

  /** Soft delete, hidden from every read; idempotent by `clientRequestId`; optionally suppresses re-learning. */
  async forget(owner: MemoryOwner, idInput: string, input: MemoryForget): Promise<{ id: string; revision: number; suppressed: boolean }> {
    const id = MemoryIdSchema.parse(idInput);
    const request = MemoryForgetSchema.parse(input);
    return this.db.transaction().execute(async (tx) => {
      // Same owner lock as remember: a suppressing Forget and a concurrent remember of the same text serialize.
      await this.lockOwner(tx, owner);
      const claim = await sql`INSERT INTO memory_forget_requests (owner_type, owner_id, client_request_id, memory_id)
        VALUES (${owner.type}, ${owner.ownerId}, ${request.clientRequestId}, ${id}) ON CONFLICT DO NOTHING RETURNING memory_id`.execute(tx);
      if (!claim.rows.length) {
        const prior = await sql<{ revision: string; content_hash: string }>`SELECT revision::text AS revision, content_hash FROM memory_items
          WHERE ${this.where(owner)} AND id = ${id} AND state = 'forgotten'`.execute(tx);
        if (!prior.rows[0]) throw new MemoryConflictError(0);
        const suppressed = await sql`SELECT 1 FROM memory_suppressions WHERE ${this.where(owner)} AND content_hash = ${prior.rows[0].content_hash}`.execute(tx);
        return { id, revision: Number(prior.rows[0].revision), suppressed: suppressed.rows.length > 0 };
      }
      const forgotten = await sql<{ revision: string; content_hash: string }>`UPDATE memory_items
        SET state = 'forgotten', forgotten_at = now(), revision = revision + 1, updated_at = now()
        WHERE ${this.where(owner)} AND id = ${id} AND state <> 'forgotten' AND revision = ${request.baseRevision}
        RETURNING revision::text AS revision, content_hash`.execute(tx);
      if (!forgotten.rows[0]) throw await this.missOrConflict(tx, owner, id);
      if (request.suppress) {
        const count = await sql<{ count: string }>`SELECT count(*)::text AS count FROM memory_suppressions WHERE ${this.where(owner)}`.execute(tx);
        if (Number(count.rows[0]?.count) >= MEMORY_MAX_SUPPRESSIONS) throw new MemoryLimitError("suppressions");
        await sql`INSERT INTO memory_suppressions (owner_type, owner_id, content_hash)
          VALUES (${owner.type}, ${owner.ownerId}, ${forgotten.rows[0].content_hash}) ON CONFLICT DO NOTHING`.execute(tx);
      }
      return { id, revision: Number(forgotten.rows[0].revision), suppressed: request.suppress };
    });
  }

  /** Undo of Forget (5 s window): back to active and its suppression lifted. */
  async restore(owner: MemoryOwner, idInput: string, baseRevision: number): Promise<MemoryItem> {
    const id = MemoryIdSchema.parse(idInput);
    return this.db.transaction().execute(async (tx) => {
      try {
        await this.lockOwner(tx, owner);
        // At the pinned cap a restored pin comes back unpinned rather than exceeding it.
        const restored = await sql<MemoryRow & { content_hash: string }>`UPDATE memory_items
          SET state = 'active', forgotten_at = NULL, revision = revision + 1, updated_at = now(),
            pinned = pinned AND (SELECT count(*) FROM memory_items p WHERE p.owner_type = ${owner.type} AND p.owner_id = ${owner.ownerId}
              AND p.pinned AND p.state <> 'forgotten' AND p.id <> ${id}) < ${MEMORY_MAX_PINNED}
          WHERE ${this.where(owner)} AND id = ${id} AND state = 'forgotten' AND revision = ${baseRevision}
          RETURNING ${COLUMNS}, content_hash`.execute(tx);
        const row = restored.rows[0];
        if (!row) {
          const current = await sql<{ revision: string }>`SELECT revision::text AS revision FROM memory_items WHERE ${this.where(owner)} AND id = ${id}`.execute(tx);
          throw current.rows[0] ? new MemoryConflictError(Number(current.rows[0].revision)) : new MemoryNotFoundError();
        }
        await sql`DELETE FROM memory_suppressions WHERE ${this.where(owner)} AND content_hash = ${row.content_hash}`.execute(tx);
        await this.retireOverflow(tx, owner);
        return toItem(row);
      } catch (error: unknown) {
        if (isUniqueViolation(error)) throw new MemoryDuplicateError();
        throw error;
      }
    });
  }

  /** Keep a suggestion: suggested → active. */
  async confirm(owner: MemoryOwner, idInput: string, baseRevision: number): Promise<MemoryItem> {
    const id = MemoryIdSchema.parse(idInput);
    return this.db.transaction().execute(async (tx) => {
      await this.lockOwner(tx, owner);
      const confirmed = await sql<MemoryRow>`UPDATE memory_items SET state = 'active', revision = revision + 1, updated_at = now()
        WHERE ${this.where(owner)} AND id = ${id} AND state = 'suggested' AND revision = ${baseRevision}
        RETURNING ${COLUMNS}`.execute(tx);
      if (confirmed.rows[0]) { await this.retireOverflow(tx, owner); return toItem(confirmed.rows[0]); }
      throw await this.missOrConflict(tx, owner, id);
    });
  }

  private async settingsWithin(executor: Kysely<unknown> | Transaction<unknown>, owner: MemoryOwner): Promise<MemorySettings> {
    const row = await sql<{ paused: boolean; revision: string }>`SELECT paused, revision::text AS revision FROM memory_settings
      WHERE ${this.where(owner)}`.execute(executor);
    return row.rows[0] ? { paused: row.rows[0].paused, revision: Number(row.rows[0].revision) } : { paused: false, revision: 0 };
  }

  settings(owner: MemoryOwner): Promise<MemorySettings> { return this.settingsWithin(this.db, owner); }

  /**
   * Pause memory (R14.6). Revision-checked; the first write inserts at revision 1. Takes the owner lock every learn
   * holds from its Pause check to its commit, so Pause is acknowledged only once no earlier learn can still commit.
   */
  async setSettings(owner: MemoryOwner, input: { baseRevision: number; paused: boolean }): Promise<MemorySettings> {
    return this.db.transaction().execute(async (tx) => {
      await this.lockOwner(tx, owner);
      if (input.baseRevision === 0) {
        const inserted = await sql<{ paused: boolean; revision: string }>`INSERT INTO memory_settings (owner_type, owner_id, paused, revision)
          VALUES (${owner.type}, ${owner.ownerId}, ${input.paused}, 1) ON CONFLICT DO NOTHING RETURNING paused, revision::text AS revision`.execute(tx);
        if (inserted.rows[0]) return { paused: inserted.rows[0].paused, revision: Number(inserted.rows[0].revision) };
      }
      const updated = await sql<{ paused: boolean; revision: string }>`UPDATE memory_settings SET paused = ${input.paused},
          revision = revision + 1, updated_at = now()
        WHERE ${this.where(owner)} AND revision = ${input.baseRevision} RETURNING paused, revision::text AS revision`.execute(tx);
      if (updated.rows[0]) return { paused: updated.rows[0].paused, revision: Number(updated.rows[0].revision) };
      throw new MemoryConflictError((await this.settingsWithin(tx, owner)).revision);
    });
  }

  async usages(owner: MemoryOwner, idInput: string): Promise<MemoryUsage[]> {
    const item = await this.get(owner, idInput);
    const rows = await sql<{ consumer_kind: MemoryUsage["consumerKind"]; consumer_id: string; label: string | null; last_used_at: string | Date }>`
      SELECT consumer_kind, consumer_id, label, last_used_at FROM memory_usages WHERE memory_id = ${item.id}
      ORDER BY last_used_at DESC LIMIT ${MEMORY_MAX_USAGES_PER_ITEM}`.execute(this.db);
    return rows.rows.map((row) => ({
      consumerKind: row.consumer_kind, consumerId: row.consumer_id, ...(row.label ? { label: row.label } : {}), lastUsedAt: iso(row.last_used_at),
    }));
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === "23505";
}
