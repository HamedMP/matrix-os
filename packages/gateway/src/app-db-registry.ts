import { type Kysely, sql } from "kysely";
import { createAppCommitMarkersOn, createAppSchemaOn, createAppTableOn, type AppDb } from "./app-db.js";
import { parseAppSlug, type AppSlug, type TableDef } from "./app-db-types.js";

export type { TableDef };

export interface RegisterOpts {
  slug: string;
  name: string;
  description?: string;
  version?: string;
  author?: string;
  category?: string;
  tables: Record<string, TableDef>;
  /**
   * Written as this app's commit marker in the registration's transaction: it exists exactly when
   * the transaction committed. A caller that publishes files in `beforeCommit` keeps it, so that
   * after a stop it can ask which side of the commit the stop was on (hasAppCommit).
   */
  commitToken?: string;
}

/** The advisory lock a registration with a commit marker holds from its start to its end. */
function commitLockKey(slug: string, token: string) {
  return sql`hashtextextended(${`matrix-app-commit:${slug}:${token}`}, 0)`;
}

/**
 * Whether the registration that carried `token` for this app committed. False when it rolled
 * back (a failure, or a connection lost before the commit). It rejects when the database cannot
 * answer: that is not "no".
 *
 * A registration can still be finishing after its client lost the connection, and until its
 * commit is visible a plain read finds no marker. So the lookup first waits on the lock that
 * registration holds until it ends (released only after a commit is visible, or on rollback), and
 * reads the marker in a later statement. Call it with a statement timeout: a registration that
 * outlasts the wait rejects the lookup, it does not answer "not committed".
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a Kysely<any> or a Transaction<any>; the statements are raw SQL.
export async function hasAppCommit(executor: Kysely<any>, slug: string, token: string): Promise<boolean> {
  await sql`SELECT pg_advisory_xact_lock_shared(${commitLockKey(slug, token)})`.execute(executor);
  // No marker table: no registration with a marker has ever committed here.
  const table = await sql<{ present: boolean }>`SELECT to_regclass('public._app_commits') IS NOT NULL AS present`.execute(executor);
  if (table.rows[0]?.present !== true) return false;
  const marker = await sql<{ present: boolean }>`
    SELECT EXISTS (SELECT 1 FROM public._app_commits WHERE slug = ${slug} AND token = ${token}) AS present
  `.execute(executor);
  return marker.rows[0]?.present === true;
}

export interface AppRecord {
  slug: string;
  name: string;
  description: string | null;
  version: string;
  installed_version: string | null;
  author: string | null;
  category: string | null;
  tables: Record<string, TableDef>;
  created_at: string;
  updated_at: string;
}

export interface AppRegistry {
  /**
   * Creates or migrates the app's schema and writes its registry row in one transaction.
   * `beforeCommit` runs after both, still inside the transaction: when it throws, nothing is
   * committed. The caller uses it to publish what depends on the new schema. A rejection after
   * `beforeCommit` succeeded does not say which side of the commit it was on (the connection may
   * have dropped after PostgreSQL committed): the caller asks `hasCommit` before it takes its own
   * step back.
   */
  register(opts: RegisterOpts, beforeCommit?: () => Promise<void>): Promise<void>;
  /**
   * Whether the registration that carried `token` as its commit marker committed (hasAppCommit),
   * asked on a connection of its own. It rejects when the database cannot answer.
   */
  hasCommit(slug: string, token: string): Promise<boolean>;
  unregister(slug: string): Promise<void>;
  get(slug: string): Promise<AppRecord | null>;
  listApps(): Promise<AppRecord[]>;
  getSchema(slug: string): Promise<Record<string, TableDef>>;
}

export function createAppRegistry(db: AppDb, kysely: Kysely<any>): AppRegistry {
  return {
    async register(opts: RegisterOpts, beforeCommit?: () => Promise<void>): Promise<void> {
      const slug: AppSlug = parseAppSlug(opts.slug);

      await kysely.transaction().execute(async (trx) => {
        // Held until this transaction ends: a commit lookup waits on it (hasAppCommit), so it can
        // never read "no marker" while this registration may still commit.
        if (opts.commitToken) await sql`SELECT pg_advisory_xact_lock(${commitLockKey(slug, opts.commitToken)})`.execute(trx);
        // PostgreSQL DDL is transactional. Every statement runs on this transaction's connection,
        // so a migration that fails part way leaves the schema and the registry row as they were.
        await createAppSchemaOn(trx, slug);
        for (const [tableName, tableDef] of Object.entries(opts.tables)) {
          await createAppTableOn(trx, slug, tableName, tableDef.columns, tableDef.indexes, tableDef.uniqueIndexes, { strict: true });
        }

        // Upsert registry row inside transaction
        await sql`
          INSERT INTO public._apps (
            slug, name, description, version, installed_version, author, category, tables, updated_at
          )
          VALUES (
            ${slug}, ${opts.name}, ${opts.description ?? null},
            ${opts.version ?? "1.0.0"}, ${opts.version ?? "1.0.0"}, ${opts.author ?? null},
            ${opts.category ?? null}, ${JSON.stringify(opts.tables)}::jsonb,
            now()
          )
          ON CONFLICT (slug) DO UPDATE SET
            name = EXCLUDED.name,
            description = EXCLUDED.description,
            version = EXCLUDED.version,
            tables = EXCLUDED.tables,
            updated_at = now()
        `.execute(trx);
        if (opts.commitToken) {
          // Normally there since bootstrap; an owner database from before markers gets it here.
          await createAppCommitMarkersOn(trx);
          await sql`
            INSERT INTO public._app_commits (slug, token) VALUES (${slug}, ${opts.commitToken})
            ON CONFLICT (slug) DO UPDATE SET token = EXCLUDED.token, committed_at = now()
          `.execute(trx);
        }
        await beforeCommit?.();
      });
    },

    async hasCommit(slug: string, token: string): Promise<boolean> {
      const validSlug = parseAppSlug(slug);
      return kysely.transaction().execute(async (trx) => {
        await sql`SET LOCAL statement_timeout = '2s'`.execute(trx);
        return hasAppCommit(trx, validSlug, token);
      });
    },

    async unregister(slug: string): Promise<void> {
      const validSlug = parseAppSlug(slug);
      await db.dropAppSchema(validSlug);
      await sql`DELETE FROM public._apps WHERE slug = ${validSlug}`.execute(kysely);    },

    async get(slug: string): Promise<AppRecord | null> {
      const result = await sql<AppRecord>`
        SELECT slug, name, description, version, installed_version, author, category, tables,
          created_at::text AS created_at, updated_at::text AS updated_at
        FROM public._apps WHERE slug = ${slug}
      `.execute(kysely);
      return (result.rows[0] as AppRecord | undefined) ?? null;
    },

    async listApps(): Promise<AppRecord[]> {
      const result = await sql<AppRecord>`
        SELECT slug, name, description, version, installed_version, author, category, tables,
          created_at::text AS created_at, updated_at::text AS updated_at
        FROM public._apps ORDER BY name
      `.execute(kysely);
      return result.rows as AppRecord[];
    },

    async getSchema(slug: string): Promise<Record<string, TableDef>> {
      const app = await this.get(slug);
      if (!app) throw new Error(`App not found: ${slug}`);
      return app.tables;
    },
  };
}
