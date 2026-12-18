/**
 * What each fork started from, in owner Postgres (spec 2797 → rung 4: "When
 * Matrix updates the original, the owner sees an offer to merge, never a
 * silent overwrite"). One row per fork: the built-in's manifest as it was
 * forked or last merged (the merge base), and the newest original version the
 * owner chose to keep their own version over. The fork itself is the
 * owner-made block row (`owner-block-store.ts`).
 */
import { sql, type Kysely } from "kysely";
import { OwnerBlockManifestSchema, type OwnerBlockManifest } from "@matrix-os/contracts/blackboard";
import { parseJson } from "./tables.js";

export interface ForkBase {
  slug: string;
  ownerId: string;
  /** The seed manifest of the built-in at `baseVersion`: what both sides changed from. */
  base: OwnerBlockManifest | null;
  baseVersion: number;
  /** The newest original the owner kept their version over, or null. */
  keptVersion: number | null;
}

interface RawRow {
  slug: string;
  owner_id: string;
  base: unknown;
  base_version: number;
  kept_version: number | null;
}

export class ForkStore {
  constructor(private readonly db: Kysely<any>) {}

  async bootstrap(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS blackboard_block_fork (
        slug TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        base JSONB NOT NULL,
        base_version INTEGER NOT NULL,
        kept_version INTEGER,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(this.db);
    await sql`CREATE INDEX IF NOT EXISTS idx_blackboard_block_fork_owner ON blackboard_block_fork (owner_id)`.execute(this.db);
  }

  async list(ownerId: string): Promise<Map<string, ForkBase>> {
    const result = await sql<RawRow>`
      SELECT slug, owner_id, base, base_version, kept_version FROM blackboard_block_fork WHERE owner_id = ${ownerId} LIMIT 200
    `.execute(this.db);
    return new Map(result.rows.map((row) => {
      const base = OwnerBlockManifestSchema.safeParse(parseJson(row.base, null));
      return [row.slug, {
        slug: row.slug, ownerId: row.owner_id, base: base.success ? base.data : null,
        baseVersion: Number(row.base_version), keptVersion: row.kept_version === null ? null : Number(row.kept_version),
      }];
    }));
  }

  /** Records a fork's base after a build: a new fork, or a merge that moved it to a newer original. */
  async record(ownerId: string, slug: string, base: OwnerBlockManifest, version: number): Promise<void> {
    await sql`
      INSERT INTO blackboard_block_fork AS f (slug, owner_id, base, base_version)
      VALUES (${slug}, ${ownerId}, ${JSON.stringify(base)}::jsonb, ${version})
      ON CONFLICT (slug) DO UPDATE SET base = excluded.base, base_version = excluded.base_version, kept_version = NULL, updated_at = now()
      WHERE f.owner_id = excluded.owner_id
    `.execute(this.db);
  }

  /** The owner keeps their version over this original, in one statement. False when the fork is not theirs. */
  async keep(ownerId: string, slug: string, version: number): Promise<boolean> {
    const result = await sql<{ slug: string }>`
      INSERT INTO blackboard_block_fork AS f (slug, owner_id, base, base_version, kept_version)
      VALUES (${slug}, ${ownerId}, 'null'::jsonb, 0, ${version})
      ON CONFLICT (slug) DO UPDATE SET kept_version = GREATEST(coalesce(f.kept_version, 0), excluded.kept_version), updated_at = now()
      WHERE f.owner_id = excluded.owner_id
      RETURNING slug
    `.execute(this.db);
    return result.rows.length === 1;
  }
}
