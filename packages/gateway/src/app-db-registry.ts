import { type Kysely, sql } from "kysely";
import { createAppSchemaOn, createAppTableOn, type AppDb } from "./app-db.js";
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
   * committed. The caller uses it to publish what depends on the new schema. A failed commit
   * rejects after `beforeCommit` succeeded, so the caller must then take its own step back.
   */
  register(opts: RegisterOpts, beforeCommit?: () => Promise<void>): Promise<void>;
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
        await beforeCommit?.();
      });
    },

    async unregister(slug: string): Promise<void> {
      const validSlug = parseAppSlug(slug);
      await db.dropAppSchema(validSlug);
      await sql`DELETE FROM public._apps WHERE slug = ${validSlug}`.execute(kysely);
    },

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
