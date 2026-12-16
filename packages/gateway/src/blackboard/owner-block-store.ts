/**
 * Owner-made blocks in owner Postgres (spec 2797 → Owner-made blocks). One row
 * per block; the row is the source of truth for who owns a block, its
 * manifest, its revision and the bridge powers the owner approved. The bundle
 * itself is the app at `home/apps/block-<slug>` (see owner-blocks.ts).
 *
 * Slugs are unique across owners because the app directory is shared by the
 * machine: a second owner asking for a taken slug is refused, never merged.
 */
import { sql, type Kysely } from "kysely";
import {
  effectiveGrants,
  OWNER_BLOCK_LIMITS,
  OwnerBlockCapabilitySchema,
  OwnerBlockManifestSchema,
  type OwnerBlockCapability,
  type OwnerBlockManifest,
} from "@matrix-os/contracts/blackboard";
import { parseJson } from "./tables.js";

export interface OwnerBlockRow {
  ownerId: string;
  slug: string;
  manifest: OwnerBlockManifest;
  origin: "owner" | "gallery";
  grants: OwnerBlockCapability[];
  revision: number;
  bytes: number;
}

interface RawRow {
  owner_id: string;
  slug: string;
  manifest: unknown;
  origin: "owner" | "gallery";
  grants: unknown;
  revision: number;
  bytes: number;
}

function toRow(raw: RawRow): OwnerBlockRow | null {
  const manifest = OwnerBlockManifestSchema.safeParse(parseJson(raw.manifest, null));
  if (!manifest.success) return null;
  const grants = OwnerBlockCapabilitySchema.array().safeParse(parseJson(raw.grants, []));
  return {
    ownerId: raw.owner_id, slug: raw.slug, manifest: manifest.data, origin: raw.origin, revision: raw.revision, bytes: raw.bytes,
    grants: effectiveGrants(manifest.data.capabilities, grants.success ? grants.data : []),
  };
}

export class OwnerBlockStore {
  constructor(private readonly db: Kysely<any>, private readonly perOwner = OWNER_BLOCK_LIMITS.perOwner) {}

  async bootstrap(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS blackboard_owner_block (
        slug TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        manifest JSONB NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('owner', 'gallery')),
        grants JSONB NOT NULL DEFAULT '[]',
        revision INTEGER NOT NULL DEFAULT 1,
        bytes INTEGER NOT NULL,
        built_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_used_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(this.db);
    await sql`CREATE INDEX IF NOT EXISTS idx_blackboard_owner_block_owner ON blackboard_owner_block (owner_id)`.execute(this.db);
  }

  async get(slug: string): Promise<OwnerBlockRow | null> {
    const result = await sql<RawRow>`SELECT owner_id, slug, manifest, origin, grants, revision, bytes FROM blackboard_owner_block WHERE slug = ${slug}`.execute(this.db);
    return result.rows[0] ? toRow(result.rows[0]) : null;
  }

  async list(ownerId: string): Promise<OwnerBlockRow[]> {
    const result = await sql<RawRow>`
      SELECT owner_id, slug, manifest, origin, grants, revision, bytes FROM blackboard_owner_block
      WHERE owner_id = ${ownerId} ORDER BY slug LIMIT ${this.perOwner}
    `.execute(this.db);
    return result.rows.flatMap((raw) => toRow(raw) ?? []);
  }

  async count(ownerId: string): Promise<number> {
    const result = await sql<{ n: number | string }>`SELECT count(*) AS n FROM blackboard_owner_block WHERE owner_id = ${ownerId}`.execute(this.db);
    return Number(result.rows[0]?.n ?? 0);
  }

  /**
   * Records a build as the block's next revision, in one statement. A new
   * block is refused past the owner's cap and a slug owned by someone else is
   * never touched: both return null. A rebuild keeps only approvals the new
   * manifest still asks for; a gallery import starts with none.
   */
  async record(ownerId: string, input: { manifest: OwnerBlockManifest; origin: "owner" | "gallery"; bytes: number }): Promise<number | null> {
    const slug = input.manifest.type.slice("owner.".length);
    const capabilities = JSON.stringify(input.manifest.capabilities);
    const result = await sql<{ revision: number }>`
      INSERT INTO blackboard_owner_block AS b (slug, owner_id, manifest, origin, grants, bytes)
      SELECT ${slug}, ${ownerId}, ${JSON.stringify(input.manifest)}::jsonb, ${input.origin}, '[]'::jsonb, ${input.bytes}
      WHERE (SELECT count(*) FROM blackboard_owner_block WHERE owner_id = ${ownerId}) < ${this.perOwner}
         OR EXISTS (SELECT 1 FROM blackboard_owner_block WHERE slug = ${slug})
      ON CONFLICT (slug) DO UPDATE SET
        manifest = excluded.manifest,
        origin = excluded.origin,
        bytes = excluded.bytes,
        revision = b.revision + 1,
        built_at = now(),
        last_used_at = now(),
        grants = CASE WHEN excluded.origin = 'gallery' THEN '[]'::jsonb ELSE (
          SELECT coalesce(jsonb_agg(g), '[]'::jsonb) FROM jsonb_array_elements_text(b.grants) AS g
          WHERE g IN (SELECT jsonb_array_elements_text(${capabilities}::jsonb))
        ) END
      WHERE b.owner_id = excluded.owner_id
      RETURNING revision
    `.execute(this.db);
    return result.rows[0]?.revision ?? null;
  }

  /** Adds approvals at one revision. False when the block moved on or is not this owner's. */
  async grant(ownerId: string, slug: string, revision: number, capabilities: readonly OwnerBlockCapability[]): Promise<boolean> {
    const result = await sql<{ slug: string }>`
      UPDATE blackboard_owner_block SET grants = ${JSON.stringify(capabilities)}::jsonb
      WHERE slug = ${slug} AND owner_id = ${ownerId} AND revision = ${revision}
      RETURNING slug
    `.execute(this.db);
    return result.rows.length === 1;
  }

  /** Marks a block as drawn; written at most once a day per block. */
  async touch(ownerId: string, slug: string): Promise<void> {
    await sql`
      UPDATE blackboard_owner_block SET last_used_at = now()
      WHERE slug = ${slug} AND owner_id = ${ownerId} AND last_used_at < now() - interval '1 day'
    `.execute(this.db);
  }

  /**
   * Blocks built and last drawn before `cutoff` that no live view and no
   * stored revision of their owner names. A version that names the type is a
   * revision someone could restore, so its block is kept.
   */
  async unused(cutoff: Date, limit = 200): Promise<Array<{ ownerId: string; slug: string }>> {
    const result = await sql<{ owner_id: string; slug: string }>`
      SELECT b.owner_id, b.slug FROM blackboard_owner_block b
      WHERE b.built_at < ${cutoff} AND b.last_used_at < ${cutoff}
        AND NOT EXISTS (
          SELECT 1 FROM blackboard_view v
          WHERE v.owner_id = b.owner_id AND position(('"owner.' || b.slug || '"') IN v.spec::text) > 0
        )
        AND NOT EXISTS (
          SELECT 1 FROM blackboard_view_version vv JOIN blackboard_view v ON v.id = vv.view_id
          WHERE v.owner_id = b.owner_id AND position(('"owner.' || b.slug || '"') IN (vv.ops::text || coalesce(vv.inverse_ops::text, '') || coalesce(vv.snapshot::text, ''))) > 0
        )
      ORDER BY b.last_used_at LIMIT ${limit}
    `.execute(this.db);
    return result.rows.map((row) => ({ ownerId: row.owner_id, slug: row.slug }));
  }

  async remove(ownerId: string, slug: string): Promise<void> {
    await sql`DELETE FROM blackboard_owner_block WHERE slug = ${slug} AND owner_id = ${ownerId}`.execute(this.db);
  }
}
