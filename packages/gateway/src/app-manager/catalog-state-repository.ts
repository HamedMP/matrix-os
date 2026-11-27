/**
 * Owner Postgres state for Settings > Apps: when each app was first seen, its
 * hide/archive state, and daily owner open counts (spec 2712, layer 1).
 * Shared-member and Matrix.page activity live on the platform, not here.
 */
import { sql, type Kysely, type RawBuilder, type Transaction } from "kysely";
import { SAFE_SLUG } from "../app-runtime/manifest-schema.js";

export const APP_ACTIVITY_RETENTION_DAYS = 400;
export const APP_ACTIVITY_RANGES = [7, 30, 90] as const;
export type AppActivityRangeDays = (typeof APP_ACTIVITY_RANGES)[number];

/** Schemas the gateway or Postgres own; an app storage slug must never drop them. */
const RESERVED_SCHEMA = /^(public|information_schema|pg_.*)$/;
const SAFE_STORAGE_SLUG = /^[a-z][a-z0-9_-]{0,62}$/;
const FIRST_SEEN_BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AppCatalogState {
  slug: string;
  firstSeenAt: string;
  hidden: boolean;
  archivedAt: string | null;
}

export interface AppFirstSeenCandidate {
  slug: string;
  /** Postgres schema / `_apps` slug the app's storage is registered under. */
  storageSlug: string;
  manifestBirthtime: Date | null;
}

export interface OwnerOpenActivity {
  opens: number;
  lastOpenedDay: string | null;
  series: Array<{ day: string; opens: number }>;
}

export interface OwnerActivityReport {
  range: { days: AppActivityRangeDays; from: string; to: string };
  byApp: Map<string, OwnerOpenActivity>;
}

export class AppCatalogStateError extends Error {
  constructor(readonly code: "invalid" | "not_found" | "not_archived") {
    super("App catalog state request failed");
    this.name = "AppCatalogStateError";
  }
}

interface StateRow {
  app_slug: string;
  first_seen_at: Date | string;
  hidden: boolean;
  archived_at: Date | string | null;
}

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function utcDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function project(row: StateRow): AppCatalogState {
  return {
    slug: row.app_slug,
    firstSeenAt: iso(row.first_seen_at),
    hidden: row.hidden,
    archivedAt: row.archived_at === null ? null : iso(row.archived_at),
  };
}

function assertSlug(slug: string): void {
  if (!SAFE_SLUG.test(slug)) throw new AppCatalogStateError("invalid");
}

export class AppCatalogStateRepository {
  constructor(
    private readonly db: Kysely<any>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Idempotent migration. Requires `public._apps` (AppDb.bootstrap) to exist first. */
  async bootstrap(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS public.app_catalog_state (
        app_slug      text PRIMARY KEY CHECK (app_slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
        first_seen_at timestamptz NOT NULL,
        hidden        boolean NOT NULL DEFAULT false,
        archived_at   timestamptz
      )
    `.execute(this.db);
    await sql`
      CREATE TABLE IF NOT EXISTS public.app_activity_daily (
        app_slug text NOT NULL CHECK (app_slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
        day      date NOT NULL,
        source   text NOT NULL CHECK (source IN ('owner')),
        opens    integer NOT NULL DEFAULT 0 CHECK (opens >= 0),
        PRIMARY KEY (app_slug, day, source)
      )
    `.execute(this.db);
    // One row per app per day bounds growth; retention runs at each boot.
    const cutoff = utcDay(new Date(this.now().getTime() - APP_ACTIVITY_RETENTION_DAYS * DAY_MS));
    await sql`DELETE FROM public.app_activity_daily WHERE day < ${cutoff}::date`.execute(this.db);
  }

  async listStates(): Promise<Map<string, AppCatalogState>> {
    const result = await sql<StateRow>`
      SELECT app_slug, first_seen_at, hidden, archived_at FROM public.app_catalog_state
    `.execute(this.db);
    return new Map(result.rows.map((row) => [row.app_slug, project(row)]));
  }

  /**
   * First-seen is write-once: ON CONFLICT DO NOTHING keeps the earliest record
   * across concurrent listings. The value is the earliest of the manifest
   * birthtime, the `_apps` registration time, and now.
   */
  async recordFirstSeen(candidates: readonly AppFirstSeenCandidate[]): Promise<void> {
    const valid = candidates.filter((candidate) => SAFE_SLUG.test(candidate.slug));
    const now = this.now();
    for (let offset = 0; offset < valid.length; offset += FIRST_SEEN_BATCH) {
      const rows = valid.slice(offset, offset + FIRST_SEEN_BATCH).map((candidate) => sql`(
        ${candidate.slug}::text, ${candidate.storageSlug}::text,
        ${candidate.manifestBirthtime?.toISOString() ?? null}::timestamptz
      )`);
      // eslint-disable-next-line no-await-in-loop -- bounded batches keep each statement small
      await sql`
        INSERT INTO public.app_catalog_state (app_slug, first_seen_at)
        SELECT candidate.slug, LEAST(candidate.birth, registered.created_at, ${now.toISOString()}::timestamptz)
        FROM (VALUES ${sql.join(rows)}) AS candidate(slug, storage_slug, birth)
        LEFT JOIN public._apps registered ON registered.slug = candidate.storage_slug
        ON CONFLICT (app_slug) DO NOTHING
      `.execute(this.db);
    }
  }

  async setHidden(slug: string, hidden: boolean): Promise<AppCatalogState | null> {
    assertSlug(slug);
    return this.updateOne(sql`
      UPDATE public.app_catalog_state SET hidden = ${hidden}
      WHERE app_slug = ${slug}
      RETURNING app_slug, first_seen_at, hidden, archived_at
    `);
  }

  /** Keeps the original archive time so a Retry does not move it. */
  async markArchived(slug: string): Promise<AppCatalogState | null> {
    assertSlug(slug);
    return this.updateOne(sql`
      UPDATE public.app_catalog_state SET archived_at = COALESCE(archived_at, ${this.now().toISOString()}::timestamptz)
      WHERE app_slug = ${slug}
      RETURNING app_slug, first_seen_at, hidden, archived_at
    `);
  }

  async restore(slug: string): Promise<AppCatalogState | null> {
    assertSlug(slug);
    return this.updateOne(sql`
      UPDATE public.app_catalog_state SET archived_at = NULL
      WHERE app_slug = ${slug}
      RETURNING app_slug, first_seen_at, hidden, archived_at
    `);
  }

  /** One statement per open; concurrent opens serialize on the row and none is lost. */
  async recordOpen(slug: string, at: Date = this.now()): Promise<void> {
    assertSlug(slug);
    await sql`
      INSERT INTO public.app_activity_daily AS activity (app_slug, day, source, opens)
      VALUES (${slug}, ${utcDay(at)}::date, 'owner', 1)
      ON CONFLICT (app_slug, day, source) DO UPDATE SET opens = activity.opens + 1
    `.execute(this.db);
  }

  async ownerActivity(days: AppActivityRangeDays): Promise<OwnerActivityReport> {
    const today = this.now();
    const to = utcDay(today);
    const from = utcDay(new Date(today.getTime() - (days - 1) * DAY_MS));
    const [series, last] = await Promise.all([
      sql<{ app_slug: string; day: string; opens: number }>`
        SELECT app_slug, day::text AS day, opens FROM public.app_activity_daily
        WHERE source = 'owner' AND day BETWEEN ${from}::date AND ${to}::date
        ORDER BY app_slug, day
      `.execute(this.db),
      sql<{ app_slug: string; last_day: string }>`
        SELECT app_slug, max(day)::text AS last_day FROM public.app_activity_daily
        WHERE source = 'owner' GROUP BY app_slug
      `.execute(this.db),
    ]);
    const byApp = new Map<string, OwnerOpenActivity>();
    for (const row of last.rows) {
      byApp.set(row.app_slug, { opens: 0, lastOpenedDay: row.last_day, series: [] });
    }
    for (const row of series.rows) {
      const entry = byApp.get(row.app_slug);
      if (!entry) continue;
      const opens = Number(row.opens);
      entry.opens += opens;
      entry.series.push({ day: row.day, opens });
    }
    return { range: { days, from, to }, byApp };
  }

  /**
   * Deletes an archived app's owner data in one transaction: its storage
   * schema, `_apps` row, KV rows, activity and catalog state. `removeFiles`
   * runs last, inside the transaction, so a file failure rolls every row back.
   * If the commit itself fails after files were removed, the archived row
   * survives and a retry (with `storageSlug` null, since the files that name
   * it are gone) finishes the slug-keyed rows; the schema is then orphaned.
   */
  async deleteArchivedApp(
    slug: string,
    storageSlug: string | null,
    removeFiles: () => Promise<void>,
  ): Promise<void> {
    assertSlug(slug);
    // `null` means the storage slug is unknown (files already gone). A slug the
    // registry could never provision, or a reserved schema, is never dropped.
    const ownedStorage = storageSlug !== null && SAFE_STORAGE_SLUG.test(storageSlug) && !RESERVED_SCHEMA.test(storageSlug)
      ? storageSlug : null;
    const storageKeys = ownedStorage ? [slug, ownedStorage] : [slug];
    await this.db.transaction().execute(async (trx: Transaction<any>) => {
      const state = await sql<{ archived_at: Date | string | null }>`
        SELECT archived_at FROM public.app_catalog_state WHERE app_slug = ${slug} FOR UPDATE
      `.execute(trx);
      const row = state.rows[0];
      if (!row) throw new AppCatalogStateError("not_found");
      if (row.archived_at === null) throw new AppCatalogStateError("not_archived");
      if (ownedStorage) {
        const registered = await sql<{ slug: string }>`
          DELETE FROM public._apps WHERE slug = ${ownedStorage} RETURNING slug
        `.execute(trx);
        // Only a registry-provisioned schema is dropped (validated identifier).
        if (registered.rows.length > 0) {
          await sql.raw(`DROP SCHEMA IF EXISTS "${ownedStorage}" CASCADE`).execute(trx);
        }
      }
      await sql`DELETE FROM public._kv WHERE app IN (${sql.join(storageKeys)})`.execute(trx);
      await sql`DELETE FROM public.app_activity_daily WHERE app_slug = ${slug}`.execute(trx);
      await sql`DELETE FROM public.app_catalog_state WHERE app_slug = ${slug}`.execute(trx);
      await removeFiles();
    });
  }

  private async updateOne(query: RawBuilder<StateRow>): Promise<AppCatalogState | null> {
    const result = await query.execute(this.db);
    const row = result.rows[0];
    return row ? project(row) : null;
  }
}
