import { sql, type Kysely } from "kysely";
import type { BrainDatabase } from "../database.js";
import { BRAIN_INDEX_BODY_MAX_BYTES, noteNameFromPath, parseNote, truncateUtf8 } from "./markdown.js";

const LINK_INSERT_CHUNK = 500;

/** The `brain_items`/`brain_links` mirror of the vault. Files stay the source of truth; this is rebuildable. */
export class VaultIndex {
  private sourceIdPromise: Promise<string> | null = null;

  constructor(private readonly db: Kysely<BrainDatabase>, readonly ownerId: string, private readonly computerId: string | null = null) {}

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

  /** Upserts one note and replaces its outgoing links in one transaction. Returns false when nothing changed. */
  async upsertNote(path: string, content: string, contentHash: string, occurredAt: Date): Promise<boolean> {
    const sourceId = await this.sourceId();
    const parsed = parseNote(path, content);
    return this.db.transaction().execute(async (trx) => {
      const row = await trx.insertInto("brain_items")
        .values({
          source_id: sourceId, scope_id: this.ownerId, external_id: path, kind: "note", title: parsed.title,
          body: truncateUtf8(content, BRAIN_INDEX_BODY_MAX_BYTES), path, permalink: null, computer_id: this.computerId,
          occurred_at: occurredAt, content_hash: contentHash,
        })
        .onConflict((oc) => oc.columns(["source_id", "external_id"]).doUpdateSet({
          title: (eb) => eb.ref("excluded.title"), body: (eb) => eb.ref("excluded.body"),
          occurred_at: (eb) => eb.ref("excluded.occurred_at"), content_hash: (eb) => eb.ref("excluded.content_hash"),
          deleted_at: null, updated_at: sql`now()`,
        }).where(sql<boolean>`brain_items.content_hash IS DISTINCT FROM excluded.content_hash OR brain_items.deleted_at IS NOT NULL`))
        .returning("id")
        .executeTakeFirst();
      if (!row) return false;
      await trx.deleteFrom("brain_links").where("from_item_id", "=", row.id).where("kind", "=", "wikilink").execute();
      for (let i = 0; i < parsed.links.length; i += LINK_INSERT_CHUNK) {
        await trx.insertInto("brain_links")
          .values(parsed.links.slice(i, i + LINK_INSERT_CHUNK).map((target) => ({ from_item_id: row.id, kind: "wikilink" as const, to_target: target, to_item_id: null })))
          .onConflict((oc) => oc.doNothing())
          .execute();
      }
      return true;
    });
  }

  async removeNote(path: string): Promise<void> {
    const sourceId = await this.sourceId();
    await this.db.transaction().execute(async (trx) => {
      const row = await trx.updateTable("brain_items").set({ deleted_at: sql`now()` })
        .where("source_id", "=", sourceId).where("external_id", "=", path).where("deleted_at", "is", null)
        .returning("id").executeTakeFirst();
      if (row) await trx.deleteFrom("brain_links").where("from_item_id", "=", row.id).execute();
    });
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
        const rows = await trx.updateTable("brain_items").set({ deleted_at: sql`now()` })
          .where("source_id", "=", sourceId).where("external_id", "in", batch).where("deleted_at", "is", null)
          .returning("id").execute();
        if (rows.length > 0) await trx.deleteFrom("brain_links").where("from_item_id", "in", rows.map((row) => row.id)).execute();
        return rows.length;
      });
    }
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
