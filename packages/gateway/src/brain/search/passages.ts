import { sql, type Kysely, type RawBuilder } from "kysely";
import type { BrainDatabase } from "../database.js";

export function noteTextMatches(query: RawBuilder<unknown>): RawBuilder<boolean> {
  return sql<boolean>`(search @@ ${query}
    OR id IN (SELECT p.item_id FROM brain_item_passages p WHERE p.search @@ ${query}))`;
}

/**
 * Use PostgreSQL's parsed web query so quoted text, hyphenated words and stemming
 * have exactly the same interpretation in the exclusion check. Web-search syntax
 * produces a top-level disjunction of terms and phrases, with negation on an atom.
 */
export async function searchNoteMatches(db: Kysely<BrainDatabase>, text: string, query: RawBuilder<unknown>): Promise<RawBuilder<boolean>> {
  if (!text.includes("-")) return noteTextMatches(query);
  const parsed = await sql<{ terms: string }>`SELECT (${query})::text AS terms`.execute(db);
  const clauses = parsed.rows[0]!.terms.split(" | ");
  const filters = clauses.map((clause) => {
    const matches = noteTextMatches(sql`${clause}::tsquery`);
    const exclusions = [...clause.matchAll(/!\s*(\([^()]+\)|'(?:[^']|'')*')/g)].map((hit) => hit[1]!);
    if (!exclusions.length) return matches;
    return sql<boolean>`(${matches} AND NOT ${noteTextMatches(sql`${exclusions.join(" | ")}::tsquery`)})`;
  });
  return sql<boolean>`(${sql.join(filters, sql` OR `)})`;
}
