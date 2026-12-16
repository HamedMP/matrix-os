/**
 * Where publications live (spec 2797 → Sharing and publishing; Resource
 * limits). Owner Postgres is the source of truth for every publication the
 * owner made: `blackboard_publication` holds each matrix.page page with its
 * last good HTML (the page store a host serves from) and each gallery
 * listing the owner published. `blackboard_gallery_listing` holds gallery
 * packages; on a runtime it is this machine's gallery.
 *
 * - At most 10 live or paused pages per owner, counted and inserted under a
 *   per-owner transaction lock, so two publishes cannot both take the tenth.
 * - One live publication per owner, target and destination: a republish
 *   updates it (the partial unique index backs this with ON CONFLICT).
 * - Takedown is one statement: the page's HTML is deleted at once and
 *   `serve` stops answering before the host is told.
 */
import { randomBytes } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { GalleryPackageSchema, PUBLISH_LIMITS, type GalleryPackage, type PublicationSummary, type PublishVisibility } from "@matrix-os/contracts/blackboard";
import { parseJson } from "./tables.js";

export type PublicationKind = "view" | "space" | "block";

export class PublishLimitError extends Error {
  constructor() {
    super("publish_limit");
    this.name = "PublishLimitError";
  }
}

/** A matrix.page host. The page store is canonical; the host only mirrors it. */
export interface PageHost {
  publish(page: { id: string; html: string }, options: { signal: AbortSignal }): Promise<{ url: string }>;
  remove(id: string, options: { signal: AbortSignal }): Promise<void>;
}

export interface GalleryListing {
  id: string;
  publisherId: string;
  kind: GalleryPackage["kind"];
  name: string;
  package: GalleryPackage;
}

/** The gallery packages others can import. */
export interface GalleryStore {
  put(input: { publisherId: string; name: string; package: GalleryPackage }): Promise<{ id: string }>;
  get(id: string): Promise<GalleryListing | null>;
  withdraw(publisherId: string, id: string): Promise<void>;
}

interface PublicationRow {
  id: string;
  kind: PublicationKind;
  target: string;
  visibility: PublishVisibility;
  status: "live" | "paused" | "taken_down";
  url: string;
  refresh_minutes: number | null;
  listing_id: string | null;
  created_at: Date | string;
}

const id = (prefix: string) => `${prefix}_${randomBytes(12).toString("hex")}`;

function summary(row: PublicationRow): PublicationSummary {
  return {
    id: row.id, kind: row.kind, target: row.target, visibility: row.visibility, status: row.status, url: row.url,
    refreshMinutes: row.refresh_minutes, createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function createPublishTables(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS blackboard_publication (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('view', 'space', 'block')),
      target TEXT NOT NULL,
      visibility TEXT NOT NULL CHECK (visibility IN ('link', 'gallery')),
      status TEXT NOT NULL CHECK (status IN ('live', 'paused', 'taken_down')),
      url TEXT NOT NULL,
      html TEXT,
      refresh_minutes INTEGER CHECK (refresh_minutes IS NULL OR refresh_minutes >= ${sql.lit(PUBLISH_LIMITS.minRefreshMinutes)}),
      refreshed_at TIMESTAMPTZ,
      failures INTEGER NOT NULL DEFAULT 0,
      listing_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      taken_down_at TIMESTAMPTZ
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_blackboard_publication_live
    ON blackboard_publication (owner_id, kind, target, visibility) WHERE status <> 'taken_down'
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS blackboard_gallery_listing (
      id TEXT PRIMARY KEY,
      publisher_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('view', 'space', 'block')),
      name TEXT NOT NULL,
      package JSONB NOT NULL,
      bytes INTEGER NOT NULL CHECK (bytes <= ${sql.lit(PUBLISH_LIMITS.packageBytes)}),
      status TEXT NOT NULL CHECK (status IN ('listed', 'withdrawn')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
}

export class PublicationStore {
  constructor(private readonly db: Kysely<any>, private readonly pagesPerOwner: number = PUBLISH_LIMITS.pagesPerOwner) {}

  /** Creates or refreshes the owner's page for a target. Refuses an 11th page. */
  async savePage(ownerId: string, input: { kind: PublicationKind; target: string; html: string; refreshMinutes: number; url: (id: string) => string }): Promise<{ id: string; url: string; created: boolean }> {
    return this.db.transaction().execute(async (tx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`blackboard-publish:${ownerId}`}))`.execute(tx);
      const updated = await sql<{ id: string; url: string }>`
        UPDATE blackboard_publication SET html = ${input.html}, refresh_minutes = ${input.refreshMinutes}, refreshed_at = now(), failures = 0, status = 'live'
        WHERE owner_id = ${ownerId} AND kind = ${input.kind} AND target = ${input.target} AND visibility = 'link' AND status <> 'taken_down'
        RETURNING id, url
      `.execute(tx);
      if (updated.rows[0]) return { ...updated.rows[0], created: false };
      const pageId = id("pub");
      const url = input.url(pageId);
      // The cap is checked in the insert itself, so it holds even where the lock cannot serialize two transactions.
      const inserted = await sql<{ id: string; url: string }>`
        INSERT INTO blackboard_publication (id, owner_id, kind, target, visibility, status, url, html, refresh_minutes, refreshed_at)
        SELECT ${pageId}, ${ownerId}, ${input.kind}, ${input.target}, 'link', 'live', ${url}, ${input.html}, ${input.refreshMinutes}, now()
        WHERE (SELECT count(*) FROM blackboard_publication WHERE owner_id = ${ownerId} AND visibility = 'link' AND status <> 'taken_down') < ${this.pagesPerOwner}
        ON CONFLICT (owner_id, kind, target, visibility) WHERE status <> 'taken_down' DO NOTHING
        RETURNING id, url
      `.execute(tx);
      if (inserted.rows[0]) return { ...inserted.rows[0], created: true };
      const existing = await sql<{ id: string; url: string }>`
        SELECT id, url FROM blackboard_publication
        WHERE owner_id = ${ownerId} AND kind = ${input.kind} AND target = ${input.target} AND visibility = 'link' AND status <> 'taken_down'
      `.execute(tx);
      if (!existing.rows[0]) throw new PublishLimitError();
      return { ...existing.rows[0], created: false };
    });
  }

  /** Records a gallery listing for a target; returns the listing it replaced, for the caller to withdraw. */
  async saveListing(ownerId: string, input: { kind: PublicationKind; target: string; listingId: string; url: string }): Promise<{ id: string; replaced: string | null }> {
    return this.db.transaction().execute(async (tx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`blackboard-publish:${ownerId}`}))`.execute(tx);
      const previous = await sql<{ id: string; listing_id: string | null }>`
        SELECT id, listing_id FROM blackboard_publication
        WHERE owner_id = ${ownerId} AND kind = ${input.kind} AND target = ${input.target} AND visibility = 'gallery' AND status <> 'taken_down'
        FOR UPDATE
      `.execute(tx);
      const row = previous.rows[0];
      if (row) {
        await sql`UPDATE blackboard_publication SET listing_id = ${input.listingId}, url = ${input.url} WHERE id = ${row.id}`.execute(tx);
        return { id: row.id, replaced: row.listing_id };
      }
      const publicationId = id("pub");
      await sql`
        INSERT INTO blackboard_publication (id, owner_id, kind, target, visibility, status, url, listing_id)
        VALUES (${publicationId}, ${ownerId}, ${input.kind}, ${input.target}, 'gallery', 'live', ${input.url}, ${input.listingId})
        ON CONFLICT (owner_id, kind, target, visibility) WHERE status <> 'taken_down' DO NOTHING
      `.execute(tx);
      return { id: publicationId, replaced: null };
    });
  }

  async list(ownerId: string): Promise<PublicationSummary[]> {
    const result = await sql<PublicationRow>`
      SELECT id, kind, target, visibility, status, url, refresh_minutes, listing_id, created_at FROM blackboard_publication
      WHERE owner_id = ${ownerId} AND status <> 'taken_down' ORDER BY created_at DESC LIMIT 100
    `.execute(this.db);
    return result.rows.map(summary);
  }

  /** Stops a publication at once. Null when the owner has no such live publication (a repeat takedown included). */
  async takeDown(ownerId: string, publicationId: string): Promise<{ visibility: PublishVisibility; listingId: string | null } | null> {
    const result = await sql<{ visibility: PublishVisibility; listing_id: string | null }>`
      UPDATE blackboard_publication SET status = 'taken_down', html = NULL, taken_down_at = now()
      WHERE id = ${publicationId} AND owner_id = ${ownerId} AND status <> 'taken_down'
      RETURNING visibility, listing_id
    `.execute(this.db);
    const row = result.rows[0];
    return row ? { visibility: row.visibility, listingId: row.listing_id } : null;
  }

  /** The page's last good HTML, or null once taken down: what a matrix.page host serves. */
  async serve(publicationId: string): Promise<string | null> {
    const result = await sql<{ html: string | null }>`
      SELECT html FROM blackboard_publication WHERE id = ${publicationId} AND visibility = 'link' AND status IN ('live', 'paused')
    `.execute(this.db);
    return result.rows[0]?.html ?? null;
  }

  /** Live pages whose refresh time has come. */
  async due(limit = 10): Promise<Array<{ id: string; ownerId: string; kind: PublicationKind; target: string }>> {
    const result = await sql<{ id: string; owner_id: string; kind: PublicationKind; target: string }>`
      SELECT id, owner_id, kind, target FROM blackboard_publication
      WHERE visibility = 'link' AND status = 'live' AND refreshed_at + make_interval(mins => refresh_minutes) <= now()
      ORDER BY refreshed_at LIMIT ${limit}
    `.execute(this.db);
    return result.rows.map((row) => ({ id: row.id, ownerId: row.owner_id, kind: row.kind, target: row.target }));
  }

  async refreshed(publicationId: string, html: string): Promise<void> {
    await sql`
      UPDATE blackboard_publication SET html = ${html}, refreshed_at = now(), failures = 0
      WHERE id = ${publicationId} AND status = 'live'
    `.execute(this.db);
  }

  /** Counts a failed refresh; the third in a row pauses the page (it keeps serving its last good HTML). */
  async refreshFailed(publicationId: string): Promise<"live" | "paused" | null> {
    const result = await sql<{ status: "live" | "paused" }>`
      UPDATE blackboard_publication SET failures = failures + 1, refreshed_at = now(),
        status = CASE WHEN failures + 1 >= ${PUBLISH_LIMITS.refreshFailures} THEN 'paused' ELSE status END
      WHERE id = ${publicationId} AND status = 'live'
      RETURNING status
    `.execute(this.db);
    return result.rows[0]?.status ?? null;
  }
}

/** This machine's gallery, in owner Postgres. A platform-wide gallery implements the same interface. */
export class PostgresGalleryStore implements GalleryStore {
  constructor(private readonly db: Kysely<any>) {}

  async put(input: { publisherId: string; name: string; package: GalleryPackage }): Promise<{ id: string }> {
    const listingId = id("gal");
    const json = JSON.stringify(input.package);
    const bytes = Buffer.byteLength(json);
    if (bytes > PUBLISH_LIMITS.packageBytes) throw new PublishLimitError();
    await sql`
      INSERT INTO blackboard_gallery_listing (id, publisher_id, kind, name, package, bytes, status)
      VALUES (${listingId}, ${input.publisherId}, ${input.package.kind}, ${input.name.slice(0, 60)}, ${json}::jsonb, ${bytes}, 'listed')
    `.execute(this.db);
    return { id: listingId };
  }

  async get(listingId: string): Promise<GalleryListing | null> {
    const result = await sql<{ id: string; publisher_id: string; name: string; package: unknown }>`
      SELECT id, publisher_id, name, package FROM blackboard_gallery_listing WHERE id = ${listingId} AND status = 'listed'
    `.execute(this.db);
    const row = result.rows[0];
    if (!row) return null;
    const parsed = GalleryPackageSchema.safeParse(parseJson(row.package, null));
    if (!parsed.success) return null;
    return { id: row.id, publisherId: row.publisher_id, kind: parsed.data.kind, name: row.name, package: parsed.data };
  }

  async withdraw(publisherId: string, listingId: string): Promise<void> {
    await sql`UPDATE blackboard_gallery_listing SET status = 'withdrawn' WHERE id = ${listingId} AND publisher_id = ${publisherId}`.execute(this.db);
  }
}
