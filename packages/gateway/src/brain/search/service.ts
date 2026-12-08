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
    const matches = sql<boolean>`(search @@ websearch_to_tsquery('english', ${q}) OR title ILIKE ${like} ESCAPE '\\')`;
    const [rows, totals, searched, apps] = await Promise.all([
      this.options.db.selectFrom("brain_items")
        .select(["id", "kind", "title", "path", "occurred_at"])
        .select(sql<string>`ts_headline('english', left(body, 20000), websearch_to_tsquery('english', ${q}),
          ${`StartSel=${HL_START},StopSel=${HL_END},MaxWords=30,MinWords=12,MaxFragments=1,HighlightAll=false`})`.as("headline"))
        .select(sql<number>`ts_rank(search, websearch_to_tsquery('english', ${q})) + CASE WHEN title ILIKE ${like} ESCAPE '\\' THEN 1 ELSE 0 END`.as("rank"))
        .where("source_id", "=", sourceId).where("deleted_at", "is", null).where(matches)
        .orderBy("rank", "desc").orderBy("occurred_at", "desc").limit(limit)
        .execute(),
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
