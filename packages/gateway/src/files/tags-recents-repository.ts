import { sql, type Kysely } from "kysely";
import { FILE_RECENTS_LIMIT, FILE_TAGS_PER_OWNER, type FileTag, type FilesRecentsResponse, type FilesTagsResponse } from "@matrix-os/contracts";

/**
 * Per-computer Files metadata in the owner's Postgres (spec 2787 "Data model"):
 * `file_tags` (≤ 10k per owner, idempotent set/unset) and `file_recents`
 * (upsert and trim to 200 in one transaction). The owner advisory lock makes
 * the caps hold under concurrent writers.
 */
const TAG_PAGE = 500;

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

    /** Tags follow a rename or move: the path and everything under it. */
    async moveTags(ownerId: string, from: string, to: string): Promise<void> {
      await db.transaction().execute(async (trx) => {
        await lockOwner(trx, "file_tags", ownerId);
        await sql`UPDATE file_tags SET path = ${to} || substr(path, ${from.length + 1})
          WHERE owner_id = ${ownerId} AND (path = ${from} OR left(path, ${from.length + 1}) = ${`${from}/`})`.execute(trx);
        // Recent files follow the rename too (a stale row at the new path gives way first).
        await lockOwner(trx, "file_recents", ownerId);
        await sql`DELETE FROM file_recents WHERE owner_id = ${ownerId}
          AND (path = ${to} OR left(path, ${to.length + 1}) = ${`${to}/`})`.execute(trx);
        await sql`UPDATE file_recents SET path = ${to} || substr(path, ${from.length + 1})
          WHERE owner_id = ${ownerId} AND (path = ${from} OR left(path, ${from.length + 1}) = ${`${from}/`})`.execute(trx);
      });
    },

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
