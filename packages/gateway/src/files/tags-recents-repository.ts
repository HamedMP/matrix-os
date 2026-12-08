import { sql, type Kysely } from "kysely";
import { FILE_RECENTS_LIMIT, FILE_TAGS_PER_OWNER, type FileTag, type FilesRecentsResponse, type FilesTagsResponse } from "@matrix-os/contracts";

/**
 * Per-computer Files metadata in the owner's Postgres (spec 2787 "Data model"):
 * `file_tags` (≤ 10k per owner, idempotent set/unset) and `file_recents`
 * (upsert and trim to 200 in one transaction). The owner advisory lock makes
 * the caps hold under concurrent writers.
 */
const TAG_PAGE = 500;
/** Rows per INSERT when moved tags are written back (an owner has at most 10k). */
const MOVE_INSERT_CHUNK = 500;

export class FileTagsLimitError extends Error {
  constructor() {
    super("Too many tags");
    this.name = "FileTagsLimitError";
  }
}

function lockOwner(trx: Kysely<any>, table: string, ownerId: string) {
  return sql`SELECT pg_advisory_xact_lock(hashtext(${`${table}:${ownerId}`}))`.execute(trx);
}

export function createFileTagsRecentsRepository(db: Kysely<any>) {
  /**
   * Tags and Recent files follow a set of renames that happened together (one
   * rename, or a whole batch), in one transaction. The rows leave their old
   * paths before any arrives at a new one, so a batch that swaps two names
   * swaps their tags instead of merging them. Rows already at a destination
   * belong to a file that is no longer there and give way.
   *
   * A move is not idempotent (a swap applied twice swaps back). With `moveId`
   * the id is recorded in the same transaction, and a move already recorded is
   * skipped: a retry after a lost answer, or a replay after a crash, applies once.
   *
   * With `merge` (a move applied late, after the rename it follows) rows at a
   * destination are kept: the file may have been tagged or opened under its new
   * name since, and those rows are newer than the ones arriving. Tags are united
   * and the later opening time wins.
   */
  async function movePaths(ownerId: string, moves: ReadonlyArray<{ from: string; to: string }>, moveId?: string, options: { merge?: boolean } = {}): Promise<void> {
    if (moves.length === 0) return;
    const sources = moves.map((move) => move.from);
    const targets = moves.map((move) => move.to);
    const moved = (path: string): string => {
      const move = moves.find(({ from }) => path === from || path.startsWith(`${from}/`));
      return move ? move.to + path.slice(move.from.length) : path;
    };
    /** `path` is one of `paths` or lies under one of them. */
    const at = (paths: string[]) => sql`(path = ANY(${paths}::text[]) OR EXISTS (
      SELECT 1 FROM unnest(${paths}::text[]) AS folder(prefix) WHERE left(path, length(folder.prefix) + 1) = folder.prefix || '/'))`;
    await db.transaction().execute(async (trx) => {
      await lockOwner(trx, "file_tags", ownerId);
      await lockOwner(trx, "file_recents", ownerId);
      if (moveId !== undefined) {
        const first = await sql`INSERT INTO file_moves_applied (owner_id, move_id) VALUES (${ownerId}, ${moveId})
          ON CONFLICT DO NOTHING RETURNING move_id`.execute(trx);
        if (first.rows.length === 0) return;
        // Ids only matter while a move can still be retried or replayed; older ones go.
        await sql`DELETE FROM file_moves_applied WHERE owner_id = ${ownerId} AND applied_at < now() - interval '30 days'`.execute(trx);
      }
      const tags = await sql<{ path: string; tag: FileTag; created_at: Date | string }>`
        DELETE FROM file_tags WHERE owner_id = ${ownerId} AND ${at(sources)} RETURNING path, tag, created_at`.execute(trx);
      if (!options.merge) await sql`DELETE FROM file_tags WHERE owner_id = ${ownerId} AND ${at(targets)}`.execute(trx);
      for (let start = 0; start < tags.rows.length; start += MOVE_INSERT_CHUNK) {
        await trx.insertInto("file_tags")
          .values(tags.rows.slice(start, start + MOVE_INSERT_CHUNK).map((row) => ({ owner_id: ownerId, path: moved(row.path), tag: row.tag, created_at: row.created_at })))
          .onConflict((conflict) => conflict.doNothing())
          .execute();
      }
      const recents = await sql<{ path: string; opened_at: Date | string }>`
        DELETE FROM file_recents WHERE owner_id = ${ownerId} AND ${at(sources)} RETURNING path, opened_at`.execute(trx);
      if (!options.merge) await sql`DELETE FROM file_recents WHERE owner_id = ${ownerId} AND ${at(targets)}`.execute(trx);
      if (recents.rows.length > 0) {
        await trx.insertInto("file_recents")
          .values(recents.rows.map((row) => ({ owner_id: ownerId, path: moved(row.path), opened_at: row.opened_at })))
          .onConflict((conflict) => options.merge
            ? conflict.columns(["owner_id", "path"]).doUpdateSet({ opened_at: sql`GREATEST(file_recents.opened_at, excluded.opened_at)` })
            : conflict.doNothing())
          .execute();
      }
    });
  }

  return {
    async bootstrap(): Promise<void> {
      await sql`CREATE TABLE IF NOT EXISTS file_tags (
        owner_id TEXT NOT NULL,
        path TEXT NOT NULL,
        tag TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id, path, tag)
      )`.execute(db);
      await sql`CREATE INDEX IF NOT EXISTS idx_file_tags_owner_tag ON file_tags(owner_id, tag)`.execute(db);
      await sql`CREATE TABLE IF NOT EXISTS file_recents (
        owner_id TEXT NOT NULL,
        path TEXT NOT NULL,
        opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id, path)
      )`.execute(db);
      await sql`CREATE INDEX IF NOT EXISTS idx_file_recents_owner_opened ON file_recents(owner_id, opened_at DESC)`.execute(db);
      await sql`CREATE TABLE IF NOT EXISTS file_moves_applied (
        owner_id TEXT NOT NULL,
        move_id TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id, move_id)
      )`.execute(db);
    },

    async setTag(ownerId: string, path: string, tag: FileTag, on: boolean): Promise<void> {
      await db.transaction().execute(async (trx) => {
        await lockOwner(trx, "file_tags", ownerId);
        if (!on) {
          await sql`DELETE FROM file_tags WHERE owner_id = ${ownerId} AND path = ${path} AND tag = ${tag}`.execute(trx);
          return;
        }
        // Re-applying an existing tag is a no-op that succeeds even at the cap.
        const existing = await sql`SELECT 1 FROM file_tags WHERE owner_id = ${ownerId} AND path = ${path} AND tag = ${tag}`.execute(trx);
        if (existing.rows.length > 0) return;
        const count = await sql<{ count: string }>`SELECT count(*)::text AS count FROM file_tags WHERE owner_id = ${ownerId}`.execute(trx);
        if (Number(count.rows[0]?.count ?? 0) >= FILE_TAGS_PER_OWNER) throw new FileTagsLimitError();
        await sql`INSERT INTO file_tags (owner_id, path, tag) VALUES (${ownerId}, ${path}, ${tag}) ON CONFLICT DO NOTHING`.execute(trx);
      });
    },

    /** Tags of the entries directly in `dir` (and `dir` itself). */
    async tagsInDir(ownerId: string, dir: string): Promise<FilesTagsResponse> {
      const prefix = dir ? `${dir}/` : "";
      const rows = await sql<{ path: string; tag: FileTag }>`
        SELECT path, tag FROM file_tags
        WHERE owner_id = ${ownerId}
          AND (path = ${dir} OR (left(path, ${prefix.length}) = ${prefix} AND position('/' in substr(path, ${prefix.length + 1})) = 0))
        ORDER BY path, tag LIMIT ${TAG_PAGE + 1}`.execute(db);
      return { tags: rows.rows.slice(0, TAG_PAGE), truncated: rows.rows.length > TAG_PAGE };
    },

    async filesWithTag(ownerId: string, tag: FileTag): Promise<FilesTagsResponse> {
      const rows = await sql<{ path: string; tag: FileTag }>`
        SELECT path, tag FROM file_tags WHERE owner_id = ${ownerId} AND tag = ${tag}
        ORDER BY created_at DESC LIMIT ${TAG_PAGE + 1}`.execute(db);
      return { tags: rows.rows.slice(0, TAG_PAGE), truncated: rows.rows.length > TAG_PAGE };
    },

    /** Tags and Recent files follow a rename or move: the path and everything under it. */
    moveTags: (ownerId: string, from: string, to: string): Promise<void> => movePaths(ownerId, [{ from, to }]),
    movePaths,

    async recordOpen(ownerId: string, path: string): Promise<void> {
      await db.transaction().execute(async (trx) => {
        await lockOwner(trx, "file_recents", ownerId);
        await sql`INSERT INTO file_recents (owner_id, path, opened_at) VALUES (${ownerId}, ${path}, now())
          ON CONFLICT (owner_id, path) DO UPDATE SET opened_at = now()`.execute(trx);
        await sql`DELETE FROM file_recents WHERE owner_id = ${ownerId} AND path NOT IN (
          SELECT path FROM file_recents WHERE owner_id = ${ownerId} ORDER BY opened_at DESC, path LIMIT ${FILE_RECENTS_LIMIT}
        )`.execute(trx);
      });
    },

    async recents(ownerId: string): Promise<FilesRecentsResponse> {
      const rows = await sql<{ path: string; opened_at: Date | string }>`
        SELECT path, opened_at FROM file_recents WHERE owner_id = ${ownerId}
        ORDER BY opened_at DESC, path LIMIT ${FILE_RECENTS_LIMIT}`.execute(db);
      return { recents: rows.rows.map((row) => ({ path: row.path, openedAt: new Date(row.opened_at).toISOString() })) };
    },
  };
}

export type FileTagsRecentsRepository = ReturnType<typeof createFileTagsRecentsRepository>;
