import { sql, type Kysely } from "kysely";
import { BRAIN_NOTE_MAX_BYTES } from "@matrix-os/contracts/brain";
import { brainCopyHash, brainParentBindings, registerBrainCopy, requireBrainSource, type BrainGoogleBinding } from "../sources/provenance.js";
import type { BrainDatabase } from "../database.js";
import { writableBrainMovePaths } from "../file-move-journal.js";
import { BRAIN_INDEX_BODY_MAX_BYTES, noteNameFromPath, parseNote, truncateUtf8 } from "./markdown.js";

const LINK_INSERT_CHUNK = 500;
/** The most notes the index holds; the same number as the vault scan cap. */
export const BRAIN_INDEX_MAX_NOTES = 50_000;
/** Mixed into the per-vault advisory key that serializes new-note admission. */
const ADMISSION_LOCK_SEED = 278_500_702;
/** Within this many notes of the cap, every new note counts the table before it is admitted. */
const ADMISSION_COUNT_HEADROOM = 1_000;

/**
 * A note longer than the preview is also indexed in pieces of this many characters, each starting
 * this far back inside the one before it. A piece is small enough that Postgres keeps every word
 * position in its search vector, and the overlap keeps a phrase that crosses a cut in one piece.
 */
export const BRAIN_PASSAGE_CHARS = 4_096;
export const BRAIN_PASSAGE_OVERLAP_CHARS = 512;
/** A document this short cannot hit PostgreSQL's per-lexeme position cap. */
export const BRAIN_SINGLE_VECTOR_MAX_CHARS = 510;
const PASSAGE_INSERT_CHUNK = 50;
const WHITESPACE = /\s/;

/** Cuts text into bounded, overlapping passages. Cuts fall on whitespace where there is some nearby, and never inside a surrogate pair. */
export function splitPassages(
  text: string, chars = BRAIN_PASSAGE_CHARS, overlap = BRAIN_PASSAGE_OVERLAP_CHARS,
): Array<{ start: number; text: string }> {
  const slack = overlap / 2;
  const passages: Array<{ start: number; text: string }> = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + chars);
    if (end < text.length) {
      let cut = end;
      while (cut > end - slack && !WHITESPACE.test(text[cut - 1]!)) cut -= 1;
      if (cut > end - slack) end = cut;
      else if ((text.charCodeAt(end - 1) & 0xfc00) === 0xd800) end -= 1;
    }
    passages.push({ start, text: text.slice(start, end) });
    if (end >= text.length) break;
    let next = end - overlap;
    let wordStart = next;
    while (wordStart < next + slack && !WHITESPACE.test(text[wordStart - 1]!)) wordStart += 1;
    if (wordStart < next + slack) next = wordStart;
    else if ((text.charCodeAt(next) & 0xfc00) === 0xdc00) next += 1;
    start = Math.max(next, start + 1);
  }
  return passages;
}

export type IndexNoteResult = "indexed" | "unchanged" | "over_limit" | "fenced";
/**
 * Asked as the last step before an index write commits: false rolls the write back. Indexing passes
 * its pause, kill-switch and flag check here, so a write already under way when the owner paused
 * is never published.
 */
export type IndexWriteFence = () => boolean | Promise<boolean>;

class IndexWriteFenced extends Error {
  override readonly name = "IndexWriteFenced";
}

/** Postgres `program_limit_exceeded`: the text has more distinct words than one tsvector holds. */
function isSearchVectorTooLong(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "54000";
}

/** The `brain_items`/`brain_links` mirror of the vault. Files stay the source of truth; this is rebuildable. */
export class VaultIndex {
  private sourceIdPromise: Promise<string> | null = null;
  /** Live note count as last read, adjusted on admitted inserts; null means read it again. */
  private knownCount: number | null = null;
  private overLimit = false;
  /** Tail of the new-note writes in flight on this index; each waits for the one before it. */
  private admissions: Promise<void> = Promise.resolve();

  constructor(
    private readonly db: Kysely<BrainDatabase>, readonly ownerId: string, private readonly computerId: string | null = null,
    private readonly maxNotes = BRAIN_INDEX_MAX_NOTES,
  ) {}

  /** The owner's personal vault source row, created idempotently. */
  sourceId(): Promise<string> {
    this.sourceIdPromise ??= (async () => {
      await this.db.insertInto("brain_sources")
        .values({ scope_kind: "personal", scope_id: this.ownerId, kind: "vault", status: "active" })
        .onConflict((oc) => oc.columns(["scope_kind", "scope_id", "kind"]).doNothing())
        .execute();
      const row = await this.db.selectFrom("brain_sources").select("id")
        .where("scope_kind", "=", "personal").where("scope_id", "=", this.ownerId).where("kind", "=", "vault")
        .executeTakeFirstOrThrow();
      return row.id;
    })().catch((error: unknown) => { this.sourceIdPromise = null; throw error; });
    return this.sourceIdPromise;
  }

  /** True once a note was refused because the index is full; cleared when a full scan starts. */
  get limitReached(): boolean {
    return this.overLimit;
  }

  resetLimit(): void {
    this.overLimit = false;
  }

  /**
   * The admission-checked upsert every indexing path uses (save hooks, watcher, full scan). A note
   * already in the index is always updated; a new one is refused once the index holds the cap, and
   * the refusal is reported through `limitReached`.
   */
  async indexNote(path: string, content: string, contentHash: string, occurredAt: Date, fence?: IndexWriteFence): Promise<IndexNoteResult> {
    const outcome = await this.write(path, content, contentHash, occurredAt, true, fence);
    if (outcome === "over_limit") this.overLimit = true;
    return outcome;
  }

  /** Upserts one note and replaces its outgoing links in one transaction, without the cap. Returns false when nothing changed. */
  async upsertNote(path: string, content: string, contentHash: string, occurredAt: Date): Promise<boolean> {
    return (await this.write(path, content, contentHash, occurredAt, false)) === "indexed";
  }

  private async write(path: string, content: string, contentHash: string, occurredAt: Date, admit: boolean, fence?: IndexWriteFence): Promise<IndexNoteResult> {
    const sourceId = await this.sourceId();
    const parsed = parseNote(path, content);
    const derivedSources = new Set<string>();
    for (const match of content.matchAll(/<!-- matrix:derived source=([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}) -->/g)) {
      derivedSources.add(match[1]!);
      if (derivedSources.size > 2) return "fenced";
    }
    const body = truncateUtf8(content, BRAIN_INDEX_BODY_MAX_BYTES);
    // Passages cover the whole note whatever the search vector below ends up holding.
    const passages = content.length > BRAIN_SINGLE_VECTOR_MAX_CHARS ? splitPassages(content).map((passage) => passage.text) : [];
    // Search covers the whole note (up to the 1 MiB note cap). A note whose distinct words overflow
    // one Postgres search vector is retried with half the text, down to the 64 KiB preview.
    let budget = BRAIN_NOTE_MAX_BYTES;
    for (;;) {
      const searchText = body.length < content.length && budget > BRAIN_INDEX_BODY_MAX_BYTES ? truncateUtf8(content, budget) : null;
      try {
        const attempt = () => this.writeNote(sourceId, path, parsed, body, searchText, passages, contentHash, occurredAt, admit, [...derivedSources].sort(), fence);
        return await (admit ? this.admitInTurn(sourceId, path, attempt) : attempt());
      } catch (error: unknown) {
        // A failed write may have left the remembered count ahead of the table: read it again.
        this.knownCount = null;
        if (error instanceof IndexWriteFenced) return "fenced";
        if (searchText === null || !isSearchVectorTooLong(error)) throw error;
        budget = Math.floor(budget / 2);
      }
    }
  }

  /**
   * Runs a write that may add a note after every earlier one on this index has finished. The
   * advisory lock in the transaction orders writers on different connections; this orders the ones
   * that share a connection (where that lock is re-entrant). A note already indexed skips the line.
   */
  private async admitInTurn(sourceId: string, path: string, attempt: () => Promise<IndexNoteResult>): Promise<IndexNoteResult> {
    const live = await this.db.selectFrom("brain_items").select("id")
      .where("source_id", "=", sourceId).where("external_id", "=", path).where("deleted_at", "is", null).executeTakeFirst();
    if (live) return attempt();
    const run = this.admissions.then(attempt);
    this.admissions = run.then(() => undefined, () => undefined);
    return run;
  }

  private writeNote(
    sourceId: string, path: string, parsed: ReturnType<typeof parseNote>, body: string, searchText: string | null,
    passages: readonly string[], contentHash: string, occurredAt: Date, admit: boolean, derivedSources: string[], fence?: IndexWriteFence,
  ): Promise<IndexNoteResult> {
    return this.db.transaction().execute(async (trx) => {
      // Take the move lock before looking up provenance, including when this path has no artifact yet.
      if (!(await writableBrainMovePaths(trx, this.ownerId, [path])).length) return "fenced";
      const bindings: BrainGoogleBinding[] = [];
      const artifacts = await trx.selectFrom("brain_source_artifacts").select(["id", "source_id"])
        .where("kind", "=", "note").where("ref", "=", path)
        .where("source_id", "in", trx.selectFrom("brain_sources").select("id")
          .where("scope_kind", "=", "personal").where("scope_id", "=", this.ownerId)).limit(3).execute();
      if (artifacts.length > 2 || derivedSources.some((id) => !artifacts.some(({ source_id }) => source_id === id))) return "fenced";
      // The registry supplies taint even when a Markdown editor drops the editable fence.
      for (const artifact of artifacts) {
        await requireBrainSource(trx, this.ownerId, artifact.source_id);
        // A Files move can remap the artifact while this index write waits on the source.
        const stillHere = await trx.selectFrom("brain_source_artifacts").select("id")
          .where("id", "=", artifact.id).where("ref", "=", path).executeTakeFirst();
        if (!stillHere) return "fenced";
        const parent = (await brainParentBindings(trx, this.ownerId, "note", [artifact.id])).get(artifact.id)!;
        bindings.push(...parent);
      }
      const tainted = bindings.length > 0;
      // Retire the old item identity on a taint change. A later source starts a fresh registry copy.
      const retired = await trx.deleteFrom("brain_items").where("source_id", "=", sourceId).where("external_id", "=", path)
        .where("google_origin", "!=", tainted).executeTakeFirst();
      if (retired.numDeletedRows > 0) this.knownCount = null;
      let admitted = false;
      if (admit) {
        const live = await trx.selectFrom("brain_items").select("id")
          .where("source_id", "=", sourceId).where("external_id", "=", path).where("deleted_at", "is", null).executeTakeFirst();
        if (!live) {
          // Admission is decided here, in the transaction that inserts: new notes of one vault take
          // this lock one at a time, so two of them can never both take the last slot. The count is
          // read under the lock unless the index is known to be far from the cap (a full scan does
          // not count per file); the remembered count is only ever changed while holding the lock.
          await sql`SELECT pg_advisory_xact_lock(hashtextextended(${sourceId}::text, ${ADMISSION_LOCK_SEED}))`.execute(trx);
          if (this.knownCount === null || this.knownCount + ADMISSION_COUNT_HEADROOM >= this.maxNotes) {
            const counted = await trx.selectFrom("brain_items").select(sql<string>`count(*)`.as("n"))
              .where("source_id", "=", sourceId).where("deleted_at", "is", null).executeTakeFirstOrThrow();
            this.knownCount = Number(counted.n);
          }
          if (this.knownCount >= this.maxNotes) return "over_limit";
          admitted = true;
        }
      }
      const row = await trx.insertInto("brain_items")
        .values({
          source_id: sourceId, scope_id: this.ownerId, external_id: path, kind: "note", title: parsed.title,
          body, search_text: searchText, path, permalink: null, computer_id: this.computerId,
          occurred_at: occurredAt, content_hash: contentHash, google_origin: tainted,
        })
        .onConflict((oc) => oc.columns(["source_id", "external_id"]).doUpdateSet({
          title: (eb) => eb.ref("excluded.title"), body: (eb) => eb.ref("excluded.body"),
          search_text: (eb) => eb.ref("excluded.search_text"),
          occurred_at: (eb) => eb.ref("excluded.occurred_at"), content_hash: (eb) => eb.ref("excluded.content_hash"),
          deleted_at: null, updated_at: sql`now()`,
        }).where(sql<boolean>`brain_items.content_hash IS DISTINCT FROM excluded.content_hash OR brain_items.deleted_at IS NOT NULL`))
        .returning("id")
        .executeTakeFirst();
      if (!row) return "unchanged";
      if (tainted) await registerBrainCopy(trx, this.ownerId, "item", row.id, brainCopyHash(contentHash), bindings);
      await trx.deleteFrom("brain_links").where("from_item_id", "=", row.id).where("kind", "=", "wikilink").execute();
      for (let i = 0; i < parsed.links.length; i += LINK_INSERT_CHUNK) {
        await trx.insertInto("brain_links")
          .values(parsed.links.slice(i, i + LINK_INSERT_CHUNK).map((target) => ({ from_item_id: row.id, kind: "wikilink" as const, to_target: target, to_item_id: null })))
          .onConflict((oc) => oc.doNothing())
          .execute();
      }
      await trx.deleteFrom("brain_item_passages").where("item_id", "=", row.id).execute();
      const insertPassages = async (texts: readonly string[], start = 0) => {
        for (let i = 0; i < texts.length; i += PASSAGE_INSERT_CHUNK) {
          await trx.insertInto("brain_item_passages")
            .values(texts.slice(i, i + PASSAGE_INSERT_CHUNK).map((content, offset) => ({ item_id: row.id, seq: start + i + offset, content })))
            .execute();
        }
      };
      if (passages.length > 0) {
        await insertPassages(passages);
        // Keep the bigger windows for context and phrases, but add finer windows wherever a
        // repeated lexeme may have exhausted even a single passage's stored positions.
        const saturated = await sql<{ seq: number }>`
          SELECT seq FROM brain_item_passages p WHERE item_id = ${row.id}
          AND EXISTS (SELECT 1 FROM unnest(p.search) lexeme WHERE cardinality(lexeme.positions) >= 255)
          ORDER BY seq`.execute(trx);
        const finer = saturated.rows.flatMap(({ seq }) =>
          splitPassages(passages[seq]!, BRAIN_SINGLE_VECTOR_MAX_CHARS, 256).map((passage) => passage.text));
        await insertPassages(finer, passages.length);
      }
      // Last step before the commit: nothing is published once learning was switched off.
      if (fence && !(await fence())) throw new IndexWriteFenced();
      if (admitted && this.knownCount !== null) this.knownCount += 1;
      return "indexed";
    });
  }

  /** Soft-deletes one note. Returns whether a live row was removed (false when the fence refused it). */
  async removeNote(path: string, fence?: IndexWriteFence): Promise<boolean> {
    const sourceId = await this.sourceId();
    const removed = await this.db.transaction().execute(async (trx) => {
      if (!(await writableBrainMovePaths(trx, this.ownerId, [path])).length) return false;
      const row = await trx.updateTable("brain_items").set({ deleted_at: sql`now()` })
        .where("source_id", "=", sourceId).where("external_id", "=", path).where("deleted_at", "is", null)
        .returning("id").executeTakeFirst();
      if (row) {
        await trx.deleteFrom("brain_links").where("from_item_id", "=", row.id).execute();
        await trx.deleteFrom("brain_item_passages").where("item_id", "=", row.id).execute();
      }
      if (row && fence && !(await fence())) throw new IndexWriteFenced();
      return Boolean(row);
    }).catch((error: unknown) => {
      if (error instanceof IndexWriteFenced) return false;
      throw error;
    });
    if (removed) this.knownCount = null;
    return removed;
  }

  /** Soft-deletes many notes in batches of 1,000 per transaction (reconcile after files vanished). */
  async removeNotes(paths: readonly string[], shouldStop: () => boolean = () => false): Promise<number> {
    const sourceId = await this.sourceId();
    let removed = 0;
    for (let i = 0; i < paths.length; i += 1_000) {
      // Pause takes effect between batches: a large cleanup never runs on after the owner paused.
      if (i > 0 && shouldStop()) break;
      const batch = paths.slice(i, i + 1_000);
      removed += await this.db.transaction().execute(async (trx) => {
        const writable = await writableBrainMovePaths(trx, this.ownerId, batch);
        if (!writable.length) return 0;
        const rows = await trx.updateTable("brain_items").set({ deleted_at: sql`now()` })
          .where("source_id", "=", sourceId).where("external_id", "in", writable).where("deleted_at", "is", null)
          .returning("id").execute();
        if (rows.length > 0) {
          const ids = rows.map((row) => row.id);
          await trx.deleteFrom("brain_links").where("from_item_id", "in", ids).execute();
          await trx.deleteFrom("brain_item_passages").where("item_id", "in", ids).execute();
        }
        return rows.length;
      });
    }
    if (removed > 0) this.knownCount = null;
    return removed;
  }

  /** path → content hash of every live note item. */
  async indexedHashes(): Promise<Map<string, string>> {
    const sourceId = await this.sourceId();
    const rows = await this.db.selectFrom("brain_items").select(["external_id", "content_hash"])
      .where("source_id", "=", sourceId).where("deleted_at", "is", null).execute();
    return new Map(rows.map((row) => [row.external_id, row.content_hash]));
  }

  async liveCount(): Promise<number> {
    const sourceId = await this.sourceId();
    const row = await this.db.selectFrom("brain_items").select(sql<string>`count(*)`.as("n"))
      .where("source_id", "=", sourceId).where("deleted_at", "is", null).executeTakeFirstOrThrow();
    return Number(row.n);
  }

  /** The names a note is linked by: its file name and its title. */
  static targetsFor(path: string, title: string): string[] {
    return [...new Set([noteNameFromPath(path).toLowerCase(), title.toLowerCase()])].filter(Boolean);
  }
}
