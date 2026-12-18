/**
 * Blackboard spaces, views and versions in owner Postgres (spec 2797 →
 * Persistence). Every write takes a base revision and a mutation id, like
 * `os-view-state`: the UPDATE carries `WHERE revision = :base`, a repeated
 * mutation id returns the current state, and a view and its version row are
 * written in one transaction.
 */
import { observePostgresPoolErrors } from "@matrix-os/observability/postgres";
import { Kysely, PostgresDialect, sql, type Dialect, type Selectable, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod/v4";
import {
  BLACKBOARD_LIMITS,
  JsonPatchSchema,
  PatchError,
  SpacePatchSchema,
  SpaceSchema,
  ViewKindSchema,
  applyPatchWithInverse,
  parseView,
  type BlackboardView,
  type JsonPatchOp,
  type Space,
  type SpacePatch,
} from "@matrix-os/contracts/blackboard";
import { newViewId } from "./ids.js";
import { BlackboardConflictError, BlackboardNotFoundError, BlackboardValidationError, type ViewValidator } from "./repository-errors.js";
import { createBlackboardTables, iso, jsonb, parseJson, type BlackboardDatabase, type BlackboardViewTable } from "./tables.js";

export const BLACKBOARD_SNAPSHOT_EVERY = 50;
export const DELETED_VIEW_RETENTION_DAYS = 30;
const RECENT_MUTATION_LIMIT = 64;
const MAX_LIST = 100;

const MutationIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const AuthorSchema = z.enum(["owner", "kernel"]);

export const DEFAULT_SPACE: Space = {
  home: null,
  views: [],
  theme: { preset: "night" },
  composer: { rest: "center", voice: "tap", model: "auto" },
};

export { BlackboardConflictError, BlackboardNotFoundError, BlackboardValidationError } from "./repository-errors.js";
export type { ValidationIssue, ViewValidator } from "./repository-errors.js";

export interface SpaceResponse {
  space: Space;
  revision: number;
  updatedAt: string;
}

export interface ViewSummary {
  id: string;
  kind: string;
  name: string;
  revision: number;
  updatedAt: string;
}

export interface VersionSummary {
  revision: number;
  summary: string;
  author: "owner" | "kernel";
  at: string;
}

export type Db = Kysely<BlackboardDatabase> | Transaction<BlackboardDatabase>;
export type ViewRow = Selectable<BlackboardViewTable>;

function ids(value: unknown): string[] {
  const parsed = parseJson<unknown>(value, []);
  return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(-RECENT_MUTATION_LIMIT) : [];
}

function invalid(message: string, rule = "schema"): BlackboardValidationError {
  return new BlackboardValidationError([{ rule, message }]);
}

export function validView(raw: unknown): BlackboardView {
  const parsed = parseView(raw);
  if (!parsed.ok) throw new BlackboardValidationError(parsed.issues);
  return parsed.view as BlackboardView;
}

function versionRow(viewId: string, revision: number, ops: JsonPatchOp[], inverse: JsonPatchOp[], snapshot: BlackboardView | null, meta: { summary: string; author: "owner" | "kernel"; turnId?: string }) {
  return {
    view_id: viewId,
    revision,
    ops: jsonb(ops),
    inverse_ops: jsonb(inverse),
    snapshot: snapshot ? jsonb(snapshot) : null,
    summary: meta.summary.slice(0, 120),
    author: meta.author,
    turn_id: meta.turnId ?? null,
  };
}

export class BlackboardRepository {
  readonly kysely: Kysely<BlackboardDatabase>;
  private readonly ownsConnection: boolean;
  private readonly validate: ViewValidator | undefined;

  constructor(dialectOrKysely: Dialect | Kysely<BlackboardDatabase>, options: { validate?: ViewValidator } = {}) {
    this.validate = options.validate;
    if (dialectOrKysely instanceof Kysely) {
      this.kysely = dialectOrKysely;
      this.ownsConnection = false;
    } else {
      this.kysely = new Kysely<BlackboardDatabase>({ dialect: dialectOrKysely });
      this.ownsConnection = true;
    }
  }

  /** @internal Also used by view-batch.ts for changes across several views. */
  checkRules(view: BlackboardView, author: "owner" | "kernel", turnText?: string): void {
    const issues = this.validate?.(view, author, turnText) ?? [];
    if (issues.length > 0) throw new BlackboardValidationError(issues);
  }

  static fromConnectionString(connectionString: string): BlackboardRepository {
    const pool = new pg.Pool({ connectionString, max: 10 });
    observePostgresPoolErrors(pool, (error) => {
      console.error("[blackboard] Postgres connection error:", error.message);
    });
    return new BlackboardRepository(new PostgresDialect({ pool }));
  }

  bootstrap(): Promise<void> {
    return createBlackboardTables(this.kysely);
  }

  /** Closes the pool only when this repository created it. */
  async destroy(): Promise<void> {
    if (this.ownsConnection) await this.kysely.destroy();
  }

  // ── Space ──────────────────────────────────────────────────────────────

  async getOrCreateSpace(ownerId: string, db: Db = this.kysely): Promise<SpaceResponse> {
    await db
      .insertInto("blackboard_space")
      .values({ owner_id: ownerId, view_order: jsonb([]), theme: jsonb(DEFAULT_SPACE.theme), composer: jsonb(DEFAULT_SPACE.composer), recent_mutation_ids: jsonb([]) })
      .onConflict((conflict) => conflict.column("owner_id").doNothing())
      .execute();
    const row = await db.selectFrom("blackboard_space").selectAll().where("owner_id", "=", ownerId).executeTakeFirstOrThrow();
    return this.spaceResponse(row);
  }

  async patchSpace(ownerId: string, input: { baseRevision: number; mutationId: string; patch: SpacePatch }, db?: Db): Promise<SpaceResponse> {
    const mutationId = MutationIdSchema.parse(input.mutationId);
    const patch = SpacePatchSchema.safeParse(input.patch);
    if (!patch.success) throw invalid("The space change is not valid");
    return this.inTransaction(db, async (tx) => {
      await this.getOrCreateSpace(ownerId, tx);
      const row = await tx.selectFrom("blackboard_space").selectAll().where("owner_id", "=", ownerId).forUpdate().executeTakeFirstOrThrow();
      if (ids(row.recent_mutation_ids).includes(mutationId)) return this.spaceResponse(row);
      if (Number(row.revision) !== input.baseRevision) throw new BlackboardConflictError(Number(row.revision));
      const current = this.spaceResponse(row).space;
      if (patch.data.views && [...patch.data.views].sort().join() !== [...current.views].sort().join()) {
        throw invalid("The space's views can only be reordered here");
      }
      const next = SpaceSchema.safeParse({ ...current, ...patch.data });
      if (!next.success) throw invalid("The space change is not valid");
      const updated = await tx
        .updateTable("blackboard_space")
        .set({
          home_view_id: next.data.home,
          view_order: jsonb(next.data.views),
          theme: jsonb(next.data.theme),
          composer: jsonb(next.data.composer),
          recent_mutation_ids: jsonb([...ids(row.recent_mutation_ids), mutationId].slice(-RECENT_MUTATION_LIMIT)),
          revision: sql`revision + 1`,
          updated_at: sql`now()`,
        })
        .where("owner_id", "=", ownerId)
        .where("revision", "=", input.baseRevision)
        .returningAll()
        .executeTakeFirst();
      if (!updated) throw new BlackboardConflictError(Number(row.revision));
      return this.spaceResponse(updated);
    });
  }

  private spaceResponse(row: Selectable<BlackboardDatabase["blackboard_space"]>): SpaceResponse {
    const space = SpaceSchema.parse({
      home: row.home_view_id,
      views: parseJson(row.view_order, []),
      theme: parseJson(row.theme, DEFAULT_SPACE.theme),
      composer: parseJson(row.composer, DEFAULT_SPACE.composer),
    });
    return { space, revision: Number(row.revision), updatedAt: iso(row.updated_at) };
  }

  private async lockSpace(tx: Transaction<BlackboardDatabase>, ownerId: string): Promise<SpaceResponse> {
    await this.getOrCreateSpace(ownerId, tx);
    const row = await tx.selectFrom("blackboard_space").selectAll().where("owner_id", "=", ownerId).forUpdate().executeTakeFirstOrThrow();
    return this.spaceResponse(row);
  }

  private async setSpaceViews(tx: Transaction<BlackboardDatabase>, ownerId: string, views: string[]): Promise<void> {
    await tx
      .updateTable("blackboard_space")
      .set({ view_order: jsonb(views), revision: sql`revision + 1`, updated_at: sql`now()` })
      .where("owner_id", "=", ownerId)
      .execute();
  }

  // ── Views ──────────────────────────────────────────────────────────────

  async createView(
    ownerId: string,
    input: { kind: string; name: string; spec: Omit<BlackboardView, "id"> | Record<string, unknown>; createdBy: "owner" | "kernel"; forkedFrom?: string; turnText?: string; id?: string; turnId?: string },
    db?: Db,
  ): Promise<{ id: string; revision: number; forkedFrom: string | null }> {
    const kind = ViewKindSchema.safeParse(input.kind);
    if (!kind.success) throw invalid("Unknown view kind");
    const createdBy = AuthorSchema.parse(input.createdBy);
    const id = input.id ?? newViewId();
    const view = validView({ ...input.spec, id, kind: kind.data, name: input.name });
    this.checkRules(view, createdBy, input.turnText);
    return this.inTransaction(db, async (tx) => {
      const { space } = await this.lockSpace(tx, ownerId);
      if (space.views.length >= BLACKBOARD_LIMITS.maxViewsPerSpace) throw invalid("This space already has the most views it can hold", "max-views");
      await tx
        .insertInto("blackboard_view")
        .values({ id, owner_id: ownerId, kind: view.kind, name: view.name, spec: jsonb(view), created_by: createdBy, forked_from: input.forkedFrom ?? null, recent_mutation_ids: jsonb([]) })
        .execute();
      await tx
        .insertInto("blackboard_view_version")
        .values(versionRow(id, 1, [{ op: "replace", path: "", value: view }], [], view, { summary: input.forkedFrom ? "Forked" : "Created", author: createdBy, ...(input.turnId ? { turnId: input.turnId } : {}) }))
        .execute();
      await this.setSpaceViews(tx, ownerId, [...space.views, id]);
      return { id, revision: 1, forkedFrom: input.forkedFrom ?? null };
    });
  }

  async getView(ownerId: string, id: string): Promise<{ view: BlackboardView; revision: number }> {
    const row = await this.liveRow(this.kysely, ownerId, id);
    return { view: parseJson<BlackboardView>(row.spec, {} as BlackboardView), revision: Number(row.revision) };
  }

  async listViews(ownerId: string, options: { kind?: string; limit?: number }): Promise<ViewSummary[]> {
    let query = this.kysely
      .selectFrom("blackboard_view")
      .select(["id", "kind", "name", "revision", "updated_at"])
      .where("owner_id", "=", ownerId)
      .where("deleted_at", "is", null)
      .orderBy("updated_at", "desc")
      .orderBy("id")
      .limit(Math.min(options.limit ?? MAX_LIST, MAX_LIST));
    if (options.kind) query = query.where("kind", "=", options.kind);
    const rows = await query.execute();
    return rows.map((row) => ({ id: row.id, kind: row.kind, name: row.name, revision: Number(row.revision), updatedAt: iso(row.updated_at) }));
  }

  /** Every live view's full spec, for the home mirror. */
  async listLiveViews(ownerId: string): Promise<BlackboardView[]> {
    const rows = await this.kysely.selectFrom("blackboard_view").select("spec").where("owner_id", "=", ownerId).where("deleted_at", "is", null).limit(BLACKBOARD_LIMITS.maxViewsPerSpace).execute();
    return rows.map((row) => parseJson<BlackboardView>(row.spec, {} as BlackboardView));
  }

  async patchView(
    ownerId: string,
    id: string,
    input: { baseRevision: number; mutationId: string; ops: JsonPatchOp[]; summary: string; author: "owner" | "kernel"; turnId?: string; turnText?: string },
    db?: Db,
  ): Promise<{ revision: number }> {
    const mutationId = MutationIdSchema.parse(input.mutationId);
    const ops = JsonPatchSchema.safeParse(input.ops);
    if (!ops.success) throw invalid("The patch is not valid");
    const author = AuthorSchema.parse(input.author);
    return this.inTransaction(db, async (tx) => {
      const row = await this.liveRow(tx, ownerId, id, true);
      if (ids(row.recent_mutation_ids).includes(mutationId)) return { revision: Number(row.revision) };
      if (Number(row.revision) !== input.baseRevision) throw new BlackboardConflictError(Number(row.revision));
      const current = parseJson<BlackboardView>(row.spec, {} as BlackboardView);
      let applied: { document: BlackboardView; inverse: JsonPatchOp[] };
      try {
        applied = applyPatchWithInverse(current, ops.data as JsonPatchOp[]);
      } catch (error) {
        if (error instanceof PatchError) throw invalid(error.message, "patch");
        throw error;
      }
      if (applied.document.id !== id) throw invalid("A view's id cannot change", "patch");
      const next = validView(applied.document);
      this.checkRules(next, author, input.turnText);
      return this.writeRevision(tx, row, next, ops.data as JsonPatchOp[], applied.inverse, { summary: input.summary, author, turnId: input.turnId, mutationId });
    });
  }

  async listVersions(ownerId: string, id: string, options: { limit: number; before?: number }): Promise<VersionSummary[]> {
    await this.ownedRow(this.kysely, ownerId, id);
    let query = this.kysely
      .selectFrom("blackboard_view_version")
      .select(["revision", "summary", "author", "created_at"])
      .where("view_id", "=", id)
      .orderBy("revision", "desc")
      .limit(Math.min(options.limit, MAX_LIST));
    if (options.before !== undefined) query = query.where("revision", "<", options.before);
    const rows = await query.execute();
    return rows.map((row) => ({ revision: Number(row.revision), summary: row.summary, author: row.author, at: iso(row.created_at) }));
  }

  /** The view as it was at `revision`: the nearest snapshot at or before it, plus at most 49 patches. */
  async getViewAtRevision(ownerId: string, id: string, revision: number, db: Db = this.kysely): Promise<{ view: BlackboardView; replayed: number }> {
    await this.ownedRow(db, ownerId, id);
    const base = await db
      .selectFrom("blackboard_view_version")
      .select(["revision", "snapshot"])
      .where("view_id", "=", id)
      .where("revision", "<=", revision)
      .where("snapshot", "is not", null)
      .orderBy("revision", "desc")
      .executeTakeFirst();
    if (!base) throw new BlackboardNotFoundError();
    const steps = await db
      .selectFrom("blackboard_view_version")
      .select(["revision", "ops"])
      .where("view_id", "=", id)
      .where("revision", ">", Number(base.revision))
      .where("revision", "<=", revision)
      .orderBy("revision", "asc")
      .execute();
    if (Number(base.revision) + steps.length !== revision) throw new BlackboardNotFoundError();
    let view = parseJson<BlackboardView>(base.snapshot, {} as BlackboardView);
    for (const step of steps) view = applyPatchWithInverse(view, parseJson<JsonPatchOp[]>(step.ops, [])).document;
    return { view, replayed: steps.length };
  }

  /** Writes a new revision equal to an old one; history is never rewritten. Undo is `restore(revision - 1)`. */
  async restoreView(ownerId: string, id: string, input: { revision: number; mutationId: string; author?: "owner" | "kernel" }): Promise<{ revision: number }> {
    const mutationId = MutationIdSchema.parse(input.mutationId);
    return this.kysely.transaction().execute(async (tx) => {
      const row = await this.liveRow(tx, ownerId, id, true);
      if (ids(row.recent_mutation_ids).includes(mutationId)) return { revision: Number(row.revision) };
      if (input.revision < 1 || input.revision > Number(row.revision)) throw new BlackboardNotFoundError();
      const { view: target } = await this.getViewAtRevision(ownerId, id, input.revision, tx);
      const current = parseJson<BlackboardView>(row.spec, {} as BlackboardView);
      return this.writeRevision(tx, row, validView(target), [{ op: "replace", path: "", value: target }], [{ op: "replace", path: "", value: current }], {
        summary: `Restored revision ${input.revision}`,
        author: input.author ?? "owner",
        mutationId,
      });
    });
  }

  async forkView(ownerId: string, id: string, input: { name: string }): Promise<{ id: string; revision: number; forkedFrom: string | null }> {
    const { view } = await this.getView(ownerId, id);
    const { id: _old, ...spec } = view;
    return this.createView(ownerId, { kind: view.kind, name: input.name, spec, createdBy: "owner", forkedFrom: id });
  }

  /** Soft delete. The space's home view cannot be deleted; a deleted view is restorable for 30 days. */
  async deleteView(ownerId: string, id: string, input: { baseRevision: number }): Promise<void> {
    await this.kysely.transaction().execute(async (tx) => {
      const row = await this.liveRow(tx, ownerId, id, true);
      const { space } = await this.lockSpace(tx, ownerId);
      if (space.home === id) throw new BlackboardConflictError(Number(row.revision), "home-view");
      if (Number(row.revision) !== input.baseRevision) throw new BlackboardConflictError(Number(row.revision));
      const deleted = await tx
        .updateTable("blackboard_view")
        .set({ deleted_at: sql`now()`, updated_at: sql`now()` })
        .where("id", "=", id)
        .where("owner_id", "=", ownerId)
        .where("deleted_at", "is", null)
        .where("revision", "=", input.baseRevision)
        .returning("id")
        .executeTakeFirst();
      if (!deleted) throw new BlackboardConflictError(Number(row.revision));
      await this.setSpaceViews(tx, ownerId, space.views.filter((view) => view !== id));
    });
  }

  /** Hard-deletes views soft-deleted more than 30 days ago; their versions go with them. */
  async purgeDeletedViews(): Promise<number> {
    const purged = await this.kysely
      .deleteFrom("blackboard_view")
      .where("deleted_at", "<", sql<Date>`now() - make_interval(days => ${DELETED_VIEW_RETENTION_DAYS})`)
      .returning("id")
      .execute();
    return purged.length;
  }

  /**
   * Imports views read from the home mirror, only when the owner has no views
   * at all (a restore or a move). One transaction; returns how many were imported.
   */
  async importIfEmpty(ownerId: string, input: { space: Space; views: BlackboardView[] }): Promise<number> {
    return this.kysely.transaction().execute(async (tx) => {
      const { space } = await this.lockSpace(tx, ownerId);
      const existing = await tx.selectFrom("blackboard_view").select("id").where("owner_id", "=", ownerId).limit(1).executeTakeFirst();
      if (existing || space.views.length > 0) return 0;
      const views = input.views.slice(0, BLACKBOARD_LIMITS.maxViewsPerSpace).map(validView);
      for (const view of views) {
        await tx
          .insertInto("blackboard_view")
          .values({ id: view.id, owner_id: ownerId, kind: view.kind, name: view.name, spec: jsonb(view), created_by: "owner", forked_from: null, recent_mutation_ids: jsonb([]) })
          .execute();
        await tx.insertInto("blackboard_view_version").values(versionRow(view.id, 1, [{ op: "replace", path: "", value: view }], [], view, { summary: "Imported", author: "owner" })).execute();
      }
      const imported = new Set(views.map((view) => view.id));
      const order = input.space.views.filter((id) => imported.has(id));
      const next = SpaceSchema.parse({ ...input.space, views: order, home: input.space.home && imported.has(input.space.home) ? input.space.home : null });
      await tx
        .updateTable("blackboard_space")
        .set({ home_view_id: next.home, view_order: jsonb(next.views), theme: jsonb(next.theme), composer: jsonb(next.composer), revision: sql`revision + 1`, updated_at: sql`now()` })
        .where("owner_id", "=", ownerId)
        .execute();
      return views.length;
    });
  }

  // ── Internals ──────────────────────────────────────────────────────────

  /** Joins the caller's transaction when given one, so several writes commit or roll back together. */
  private inTransaction<T>(db: Db | undefined, run: (tx: Transaction<BlackboardDatabase>) => Promise<T>): Promise<T> {
    if (db?.isTransaction) return run(db as Transaction<BlackboardDatabase>);
    return (db ?? this.kysely).transaction().execute(run);
  }

  /** @internal Also used by view-batch.ts; call inside a transaction holding the row lock. */
  async writeRevision(
    tx: Transaction<BlackboardDatabase>,
    row: ViewRow,
    next: BlackboardView,
    ops: JsonPatchOp[],
    inverse: JsonPatchOp[],
    meta: { summary: string; author: "owner" | "kernel"; turnId?: string; mutationId: string },
  ): Promise<{ revision: number }> {
    const base = Number(row.revision);
    const revision = base + 1;
    const updated = await tx
      .updateTable("blackboard_view")
      .set({
        spec: jsonb(next),
        name: next.name,
        kind: next.kind,
        revision: sql`revision + 1`,
        recent_mutation_ids: jsonb([...ids(row.recent_mutation_ids), meta.mutationId].slice(-RECENT_MUTATION_LIMIT)),
        updated_at: sql`now()`,
      })
      .where("id", "=", row.id)
      .where("deleted_at", "is", null)
      .where("revision", "=", base)
      .returning("id")
      .executeTakeFirst();
    if (!updated) throw new BlackboardConflictError(base);
    await tx
      .insertInto("blackboard_view_version")
      .values(versionRow(row.id, revision, ops, inverse, revision % BLACKBOARD_SNAPSHOT_EVERY === 0 ? next : null, meta))
      .execute();
    return { revision };
  }

  private async ownedRow(db: Db, ownerId: string, id: string): Promise<ViewRow> {
    const row = await db.selectFrom("blackboard_view").selectAll().where("id", "=", id).where("owner_id", "=", ownerId).executeTakeFirst();
    if (!row) throw new BlackboardNotFoundError();
    return row;
  }

  /** @internal Also used by view-batch.ts. */
  async liveRow(db: Db, ownerId: string, id: string, lock = false): Promise<ViewRow> {
    let query = db.selectFrom("blackboard_view").selectAll().where("id", "=", id).where("owner_id", "=", ownerId).where("deleted_at", "is", null);
    if (lock) query = query.forUpdate();
    const row = await query.executeTakeFirst();
    if (!row) throw new BlackboardNotFoundError();
    return row;
  }
}
