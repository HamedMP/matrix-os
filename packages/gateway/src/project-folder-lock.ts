import { sql, type Kysely } from "kysely";
import { withProjectLock } from "./state-ops.js";

export interface FolderIndexEntry {
  pathKey: string;
  slug: string;
  isFolder: boolean;
}

export interface FolderIndex {
  at(pathKey: string): Promise<string[]>;
  ancestors(pathKeys: readonly string[]): Promise<string[]>;
  folders(limit: number): Promise<string[]>;
  store(entry: FolderIndexEntry): Promise<void>;
  forget(slug: string): Promise<void>;
}

export function createProjectFolderLock(getDatabase: () => Kysely<any> | null | undefined) {
  let initialized: Promise<void> | undefined;
  return async function withFolderIndex<T>(
    scope: string,
    seed: () => Promise<FolderIndexEntry[] | null>,
    operation: (index: FolderIndex) => Promise<T>,
  ): Promise<T | null> {
    const db = getDatabase();
    if (!db) return null;
    initialized ??= db.transaction().execute(async tx => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('project_folder_claims'))`.execute(tx);
      await sql`CREATE TABLE IF NOT EXISTS project_folder_claims (folder_key TEXT PRIMARY KEY)`.execute(tx);
      await sql`CREATE TABLE IF NOT EXISTS project_folder_index_scopes (scope TEXT PRIMARY KEY)`.execute(tx);
      await sql`CREATE TABLE IF NOT EXISTS project_folder_index (
        scope TEXT NOT NULL, slug TEXT NOT NULL, path_key TEXT NOT NULL, is_folder BOOLEAN NOT NULL,
        PRIMARY KEY (scope, slug)
      )`.execute(tx);
      await sql`CREATE INDEX IF NOT EXISTS project_folder_index_by_path ON project_folder_index (scope, path_key)`.execute(tx);
      await sql`CREATE INDEX IF NOT EXISTS project_folder_index_quota ON project_folder_index (scope, slug) WHERE is_folder`.execute(tx);
    }).catch((error: unknown) => {
      initialized = undefined;
      throw error;
    });
    await initialized;

    // The per-owner and computer claim serializes registration and quota.
    // Every indexed slug resolves through the authoritative registry config.
    return withProjectLock(`folder-project:${scope}`, () => db.transaction().execute(async tx => {
      await sql`SET LOCAL lock_timeout = '5s'`.execute(tx);
      await sql`INSERT INTO project_folder_claims (folder_key) VALUES (${scope}) ON CONFLICT DO NOTHING`.execute(tx);
      const index: FolderIndex = {
        async at(pathKey) {
          const result = await sql<{ slug: string }>`SELECT slug FROM project_folder_index
            WHERE scope = ${scope} AND path_key = ${pathKey} ORDER BY slug`.execute(tx);
          return result.rows.map(row => row.slug);
        },
        async ancestors(pathKeys) {
          const result = await sql<{ slug: string }>`SELECT slug FROM project_folder_index
            WHERE scope = ${scope} AND path_key IN (${sql.join(pathKeys)}) ORDER BY slug`.execute(tx);
          return result.rows.map(row => row.slug);
        },
        async folders(limit) {
          const result = await sql<{ slug: string }>`SELECT slug FROM project_folder_index
            WHERE scope = ${scope} AND is_folder ORDER BY slug LIMIT ${limit}`.execute(tx);
          return result.rows.map(row => row.slug);
        },
        async store(entry) {
          await sql`INSERT INTO project_folder_index (scope, slug, path_key, is_folder)
            VALUES (${scope}, ${entry.slug}, ${entry.pathKey}, ${entry.isFolder})
            ON CONFLICT (scope, slug) DO UPDATE SET path_key = EXCLUDED.path_key, is_folder = EXCLUDED.is_folder`.execute(tx);
        },
        async forget(slug) {
          await sql`DELETE FROM project_folder_index WHERE scope = ${scope} AND slug = ${slug}`.execute(tx);
        },
      };
      const ready = await sql`SELECT scope FROM project_folder_index_scopes WHERE scope = ${scope}`.execute(tx);
      if (ready.rows.length === 0) {
        const entries = await seed();
        if (!entries) {
          await sql`DELETE FROM project_folder_claims WHERE folder_key = ${scope}`.execute(tx);
          return null;
        }
        if (entries.length > 0) {
          const values = entries.map(entry => sql`(${scope}, ${entry.slug}, ${entry.pathKey}, ${entry.isFolder})`);
          await sql`INSERT INTO project_folder_index (scope, slug, path_key, is_folder)
            VALUES ${sql.join(values)}
            ON CONFLICT (scope, slug) DO NOTHING`.execute(tx);
        }
        await sql`INSERT INTO project_folder_index_scopes (scope) VALUES (${scope}) ON CONFLICT DO NOTHING`.execute(tx);
      }
      const result = await operation(index);
      await sql`DELETE FROM project_folder_claims WHERE folder_key = ${scope}`.execute(tx);
      return result;
    }));
  };
}
