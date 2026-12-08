import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";
import type { BrainSearchResult } from "@matrix-os/contracts/brain";
import { HL_END, HL_START, toSnippet } from "./snippet.js";

/** First-party apps whose rows Brain search covers, federated (queried in place, never copied). */
export const BRAIN_APP_SOURCES = [
  { slug: "notes", label: "Notes", table: "notes", title: "title", body: ["content", "tags"] },
  { slug: "todo", label: "Todo", table: "tasks", title: "title", body: ["text", "notes", "project"] },
  { slug: "brain-people", label: "People", table: "people", title: "name", body: ["relation", "notes"] },
  { slug: "brain-subscriptions", label: "Subscriptions", table: "subscriptions", title: "name", body: ["cadence", "currency", "renews_on", "used_on"] },
  { slug: "events", label: "Events", table: "events", title: "title", body: ["date", "time", "place", "notes"] },
  { slug: "birthdays", label: "Birthdays & dates", table: "dates", title: "name", body: ["kind", "month", "day", "year", "note", "gift_ideas"] },
  { slug: "chores", label: "Chores", table: "chores", title: "name", body: ["assignee", "day"] },
] as const;
type AppSource = (typeof BRAIN_APP_SOURCES)[number];
type AppAskFilter = { query: string } | { id: string };

const PER_APP_TIMEOUT_MS = 500;
const COLUMN_CACHE_MS = 60_000;

/** One app row as Ask reads it: the title and its columns as "label: value" text. */
export interface AppAskRow {
  slug: string;
  label: string;
  id: string;
  title: string;
  text: string;
  updatedAt: string;
}

export interface AppSearchOutcome {
  results: BrainSearchResult[];
  total: number;
  searched: number;
}

/**
 * Searches each installed first-party app's table in the owner database. An app is searched only when
 * its home manifest is the system-owned first-party one (an owner app with the same slug is skipped),
 * and only through columns that exist. Each app query has its own short statement timeout, so one
 * slow app never blocks search; a failed app is left out and logged.
 */
export class BrainAppSources {
  private columns: { at: number; bySlug: Map<string, Set<string>> } | null = null;

  constructor(private readonly db: Kysely<any>, private readonly homePath: string, private readonly computerName: () => string) {}

  private async isFirstParty(slug: string): Promise<boolean> {
    const path = join(this.homePath, "apps", slug, "matrix.json");
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.size > 256 * 1024) return false;
      const manifest = JSON.parse(await readFile(path, "utf8")) as { author?: unknown; listingTrust?: unknown };
      return manifest.author === "system" && manifest.listingTrust === "first_party";
    } catch (error: unknown) {
      if (error instanceof SyntaxError || (error instanceof Error && "code" in error && error.code === "ENOENT")) return false;
      throw error;
    }
  }

  private async existingColumns(): Promise<Map<string, Set<string>>> {
    if (this.columns && Date.now() - this.columns.at < COLUMN_CACHE_MS) return this.columns.bySlug;
    const rows = await sql<{ table_schema: string; table_name: string; column_name: string }>`
      SELECT table_schema, table_name, column_name FROM information_schema.columns
      WHERE table_schema IN (${sql.join(BRAIN_APP_SOURCES.map((source) => source.slug))})`.execute(this.db);
    const bySlug = new Map<string, Set<string>>();
    for (const row of rows.rows) {
      const source = BRAIN_APP_SOURCES.find((entry) => entry.slug === row.table_schema && entry.table === row.table_name);
      if (!source) continue;
      const set = bySlug.get(source.slug) ?? new Set<string>();
      set.add(row.column_name);
      bySlug.set(source.slug, set);
    }
    this.columns = { at: Date.now(), bySlug };
    return bySlug;
  }

  /** Ask retrieval: rows matching any of the question's words, newest first, as plain text. */
  async retrieve(question: string, limit: number): Promise<AppAskRow[]> {
    const words = [...new Set((question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 16))];
    if (words.length === 0) return [];
    const columns = await this.existingColumns();
    const rows = await Promise.all(BRAIN_APP_SOURCES.map(async (source) => {
      const present = columns.get(source.slug);
      if (!present || !present.has(source.title) || !present.has("id") || !(await this.isFirstParty(source.slug))) return [];
      try {
        return await this.retrieveOne(source, present, { query: words.join(" | ") }, limit);
      } catch (error: unknown) {
        console.warn(`[brain] app source ${source.slug} ask retrieval failed:`, error instanceof Error ? error.name : typeof error);
        return [];
      }
    }));
    return rows.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  }

  /** Recheck exactly the app row and visible passage that were serialized into the prompt. */
  async matchesAskRow(expected: AppAskRow): Promise<boolean> {
    const source = BRAIN_APP_SOURCES.find((entry) => entry.slug === expected.slug);
    const present = source && (await this.existingColumns()).get(source.slug);
    if (!source || !present?.has(source.title) || !present.has("id") || !await this.isFirstParty(source.slug)) return false;
    const [current] = await this.retrieveOne(source, present, { id: expected.id }, 1);
    return current?.title === expected.title && current.text === expected.text;
  }

  private async retrieveOne(source: AppSource, present: Set<string>, filter: AppAskFilter, limit: number): Promise<AppAskRow[]> {
    const table = sql`${sql.id(source.slug)}.${sql.id(source.table)}`;
    const title = sql`coalesce(${sql.ref(source.title)}::text, '')`;
    const labelled = source.body.filter((column) => present.has(column));
    const body = labelled.length > 0
      ? sql`concat_ws(' · ', ${sql.join(labelled.map((column) => sql`${`${column.replace(/_/g, " ")}: `} || ${sql.ref(column)}::text`))})`
      : sql`''`;
    // Match on values only; the "label: value" text is for the model, so labels never match a question.
    const values = labelled.length > 0 ? sql`concat_ws(' ', ${sql.join(labelled.map((column) => sql`${sql.ref(column)}::text`))})` : sql`''`;
    const updated = present.has("updated_at") ? sql`updated_at` : sql`now()`;
    const match = "id" in filter ? sql`app_row.id::text = ${filter.id}`
      : sql`to_tsvector('english', ${title} || ' ' || ${values}) @@ to_tsquery('english', ${filter.query})`;
    return this.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL statement_timeout = ${sql.raw(String(PER_APP_TIMEOUT_MS))}`.execute(trx);
      const result = await sql<{ id: string; title: string; body: string; updated: Date }>`
        SELECT app_row.id::text AS id, ${title} AS title, ${body} AS body, ${updated} AS updated FROM ${table} AS app_row
        WHERE ${match} AND NOT EXISTS (
          SELECT 1 FROM brain_source_artifacts AS artifact
          WHERE artifact.kind = 'app' AND artifact.app = ${source.slug} AND artifact.ref = app_row.id::text
        )
        ORDER BY ${updated} DESC LIMIT ${limit}`.execute(trx);
      return result.rows.map((row) => ({
        slug: source.slug, label: source.label, id: row.id, title: row.title || source.label,
        text: `${row.title}${row.body ? ` — ${row.body}` : ""}`.slice(0, 1200), updatedAt: new Date(row.updated).toISOString(),
      }));
    });
  }

  async search(q: string, limit: number): Promise<AppSearchOutcome> {
    const columns = await this.existingColumns();
    const outcomes = await Promise.all(BRAIN_APP_SOURCES.map(async (source) => {
      const present = columns.get(source.slug);
      if (!present || !present.has(source.title) || !present.has("id") || !(await this.isFirstParty(source.slug))) return null;
      try {
        return await this.searchOne(source, present, q, limit);
      } catch (error: unknown) {
        console.warn(`[brain] app source ${source.slug} search failed:`, error instanceof Error ? error.name : typeof error);
        return null;
      }
    }));
    const results: BrainSearchResult[] = [];
    let total = 0;
    let searched = 0;
    for (const outcome of outcomes) {
      if (!outcome) continue;
      results.push(...outcome.results);
      total += outcome.total;
      searched += outcome.searched;
    }
    return { results: results.slice(0, limit), total, searched };
  }

  private async searchOne(source: AppSource, present: Set<string>, q: string, limit: number): Promise<AppSearchOutcome> {
    const table = sql`${sql.id(source.slug)}.${sql.id(source.table)}`;
    const title = sql`coalesce(${sql.ref(source.title)}::text, '')`;
    const bodyColumns = source.body.filter((column) => present.has(column));
    const body = bodyColumns.length > 0 ? sql`concat_ws(' ', ${sql.join(bodyColumns.map((column) => sql`${sql.ref(column)}::text`))})` : sql`''`;
    const document = sql`to_tsvector('english', ${title} || ' ' || ${body})`;
    const query = sql`websearch_to_tsquery('english', ${q})`;
    const like = `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    const match = sql`(${document} @@ ${query} OR ${title} ILIKE ${like} ESCAPE '\\')`;
    const updated = present.has("updated_at") ? sql`updated_at` : sql`now()`;
    return this.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL statement_timeout = ${sql.raw(String(PER_APP_TIMEOUT_MS))}`.execute(trx);
      const rows = await sql<{ id: string; title: string; headline: string; updated: Date }>`
        SELECT id::text AS id, ${title} AS title,
          ts_headline('english', ${title} || ' — ' || ${body}, ${query}, ${`StartSel=${HL_START},StopSel=${HL_END},MaxWords=24,MinWords=8,MaxFragments=1`}) AS headline,
          ${updated} AS updated
        FROM ${table} WHERE ${match} ORDER BY ${updated} DESC LIMIT ${limit}`.execute(trx);
      const counts = await sql<{ matched: string; total: string }>`
        SELECT count(*) FILTER (WHERE ${match}) AS matched, count(*) AS total FROM ${table}`.execute(trx);
      const computerName = this.computerName();
      return {
        results: rows.rows.map((row) => ({
          id: `${source.slug}:${row.id}`, type: "app" as const, title: row.title || source.label, path: null,
          snippet: toSnippet(row.headline), occurredAt: new Date(row.updated).toISOString(),
          source: { kind: "app", label: source.label, computerName }, appSlug: source.slug,
        })),
        total: Number(counts.rows[0]?.matched ?? 0),
        searched: Number(counts.rows[0]?.total ?? 0),
      };
    });
  }
}
