import { sql, type Kysely } from "kysely";
import type { BrainSearchResponse, BrainSearchResult } from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "../database.js";
import type { VaultIndex } from "../indexer/vault-index.js";
import { HL_END, HL_START, toSnippet } from "./snippet.js";
import type { BrainAppSources } from "./app-sources.js";

export interface BrainSearchOptions {
  db: Kysely<BrainDatabase>;
  index: VaultIndex;
  computerName: () => string;
  now?: () => number;
  /** Federated app tables (Notes, Todo, personal apps); omitted, apps are not searched. */
  apps?: BrainAppSources | null;
}

/** The headline is built from this many characters of the note, starting just before the first match. */
const HEADLINE_WINDOW_CHARS = 20_000;
const HEADLINE_LEAD_CHARS = 300;
/** Query words used to locate the first match; more than this adds nothing to one snippet. */
const HEADLINE_MAX_WORDS = 8;

interface HitRow { id: string; kind: string; title: string; path: string | null; occurred_at: Date; headline: string }

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Full-text search over the owner's indexed items. The query is only ever a bound parameter to
 * `websearch_to_tsquery`, so tsquery syntax characters are plain input; a title substring match
 * covers words still being typed. Types without a producer yet are reported as unavailable.
 */
export class BrainSearchService {
  constructor(private readonly options: BrainSearchOptions) {}

  async search(q: string, limit: number): Promise<BrainSearchResponse> {
    const started = (this.options.now ?? performance.now.bind(performance))();
    const sourceId = await this.options.index.sourceId();
    const like = `%${escapeLike(q)}%`;
    const query = sql`websearch_to_tsquery('english', ${q})`;
    // A note longer than the preview is also indexed as bounded, overlapping passages. The note's own
    // vector stops counting word positions part-way through a long note, so a phrase is matched
    // within a passage; short notes have no passages and match on their own vector as before.
    const matches = sql<boolean>`(search @@ ${query} OR title ILIKE ${like} ESCAPE '\\'
      OR id IN (SELECT p.item_id FROM brain_item_passages p WHERE p.search @@ ${query}))`;
    const headlineOptions = `StartSel=${HL_START},StopSel=${HL_END},MaxWords=30,MinWords=12,MaxFragments=1,HighlightAll=false`;
    // Ranking picks the page first; only those rows have their text read. The headline of a long
    // note is built from its best matching passage. Otherwise it comes from a bounded window that
    // starts just before the first query word in the note (found by its stem at a word start), so a
    // match anywhere in a note is shown without scanning the whole note for highlights.
    const hits = sql<HitRow>`
      WITH hits AS (
        SELECT id, ts_rank(search, ${query}) + CASE WHEN title ILIKE ${like} ESCAPE '\\' THEN 1 ELSE 0 END AS rank
        FROM brain_items
        WHERE source_id = ${sourceId} AND deleted_at IS NULL AND ${matches}
        ORDER BY rank DESC, occurred_at DESC
        LIMIT ${limit}
      )
      SELECT i.id, i.kind, i.title, i.path, i.occurred_at,
        ts_headline('english',
          coalesce(passage.content, substr(doc.content, greatest(1, coalesce(first.pos, 1) - ${HEADLINE_LEAD_CHARS}), ${HEADLINE_WINDOW_CHARS})),
          ${query}, ${headlineOptions}) AS headline
      FROM hits
      JOIN brain_items i ON i.id = hits.id
      LEFT JOIN LATERAL (
        SELECT p.content FROM brain_item_passages p
        WHERE p.item_id = i.id AND p.search @@ ${query}
        ORDER BY ts_rank(p.search, ${query}) DESC, p.seq
        LIMIT 1
      ) passage ON true
      CROSS JOIN LATERAL (SELECT coalesce(i.search_text, i.body) AS content, lower(coalesce(i.search_text, i.body)) AS folded) doc
      LEFT JOIN LATERAL (
        SELECT min(strpos(doc.folded, word.found)) AS pos
        FROM (
          SELECT (regexp_match(doc.folded, '\\m' || regexp_replace(lexeme, '([^[:alnum:]])', '\\\\\\1', 'g') || '\\w*'))[1] AS found
          FROM (SELECT unnest(tsvector_to_array(to_tsvector('english', ${q}))) AS lexeme LIMIT ${HEADLINE_MAX_WORDS}) lexemes
          WHERE passage.content IS NULL
        ) word
        WHERE word.found IS NOT NULL AND word.found <> ''
      ) first ON true
      ORDER BY hits.rank DESC, i.occurred_at DESC`;
    const [rows, totals, searched, apps] = await Promise.all([
      hits.execute(this.options.db).then((result) => result.rows),
      this.options.db.selectFrom("brain_items").select(sql<string>`count(*)`.as("n"))
        .where("source_id", "=", sourceId).where("deleted_at", "is", null).where(matches)
        .executeTakeFirstOrThrow(),
      this.options.index.liveCount(),
      this.options.apps ? this.options.apps.search(q, limit) : Promise.resolve(null),
    ]);
    const computerName = this.options.computerName();
    const results: BrainSearchResult[] = rows.map((row) => {
      const snippet = toSnippet(row.headline);
      return {
        id: row.id, type: "note", title: row.title, path: row.path, snippet,
        occurredAt: new Date(row.occurred_at).toISOString(),
        source: { kind: "vault", label: "~/brain", computerName },
      };
    });
    const total = Number(totals.n);
    const ended = (this.options.now ?? performance.now.bind(performance))();
    return {
      query: q,
      groups: [
        ...(total > 0 ? [{ type: "note" as const, total, results }] : []),
        ...(apps && apps.total > 0 ? [{ type: "app" as const, total: apps.total, results: apps.results }] : []),
      ],
      searched: { note: searched, ...(apps ? { app: apps.searched } : {}) },
      // swarm-stub: chats.search from WS-5 and files.search from WS-9 — hidden, not faked, until they land.
      unavailable: [{ type: "chat", reason: "not_built" }, { type: "file", reason: "not_built" }],
      durationMs: Math.max(0, Math.round((ended - started) * 10) / 10),
    };
  }
}
