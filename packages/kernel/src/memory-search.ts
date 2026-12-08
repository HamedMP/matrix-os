import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createMemoryStore } from "./memory.js";
import type { MatrixDB } from "./db.js";

export interface MemorySearchResult {
  type: "memory" | "conversation_summary";
  content: string;
  source?: string;
}

export interface MemorySearchOptions {
  query: string;
  scope?: "all" | "memories" | "conversations";
  limit?: number;
}

export function searchMemories(
  db: MatrixDB,
  homePath: string,
  opts: MemorySearchOptions,
  /** Memories already recalled from the owner's Postgres memory; when given, the legacy SQLite store is never read. */
  liveMemories?: ReadonlyArray<{ kind: string; content: string }>,
): MemorySearchResult[] {
  const { query, scope = "all", limit = 10 } = opts;
  const results: MemorySearchResult[] = [];

  if (scope === "all" || scope === "memories") {
    if (liveMemories) {
      for (const m of liveMemories) results.push({ type: "memory", content: `[${m.kind}] ${m.content}` });
    } else if (query.trim()) {
      const memStore = createMemoryStore(db);
      const memories = memStore.recall(query, { limit });
      for (const m of memories) {
        results.push({
          type: "memory",
          content: `[${m.category}] ${m.content}`,
          source: m.source ?? undefined,
        });
      }
    }
  }

  if (scope === "all" || scope === "conversations") {
    const summariesDir = join(homePath, "system", "summaries");
    if (existsSync(summariesDir)) {
      const lowerQuery = query.toLowerCase();
      const files = readdirSync(summariesDir).filter((f) => f.endsWith(".md"));
      for (const f of files) {
        try {
          const content = readFileSync(join(summariesDir, f), "utf-8");
          if (content.toLowerCase().includes(lowerQuery)) {
            const body = content.replace(/^---[\s\S]*?---\n*/m, "").trim();
            results.push({
              type: "conversation_summary",
              content: body,
              source: f.replace(".md", ""),
            });
          }
        } catch (err: unknown) {
          console.warn("[memory-search] Could not read summary:", err instanceof Error ? err.message : String(err));
        }
      }
    }
  }

  return results.slice(0, limit);
}
