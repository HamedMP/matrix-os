import { sql, type Kysely, type Selectable } from "kysely";
import { BrainSourceKindSchema, type BrainForgetCounts } from "@matrix-os/contracts/brain";
import type { GoogleLocalPurgeCommand } from "../../google-data/purge-delivery/poller.js";
import type { BrainDatabase, BrainSourcesTable } from "../database.js";
import { BrainError } from "../errors.js";
import { BrainNoteConflict, noteEtag, type VaultService } from "../vault-service.js";
import type { AppSlug } from "../onboarding/seed-apps.js";
import { accountOnlyBrainCopies, brainCopyHash, finishBrainCopyPurge, sourceGoogleOrigin, sourceHasRetainedData, sourcesForPurge } from "./provenance.js";
import { BRAIN_GOOGLE_PURPOSE, googleCall, type BrainGoogleSourcesPort } from "./google.js";

export const FORGET_BATCH = 1_000;
export const FORGET_UNDO_MS = 5_000;
const LEASE_MS = 30_000;
const RETRY_MS = 5_000;
const NOTE_BATCH = 25;
type Source = Selectable<BrainSourcesTable>;
const apps = { "brain-people": "people", "brain-subscriptions": "subscriptions" } as const;

function learnedFrom(sourceId: string) {
  return sql<boolean>`(brain_entities.google_source_id = ${sourceId} OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(brain_entities.evidence) AS evidence
    JOIN brain_items AS i ON i.id::text = evidence->>'itemId'
    WHERE i.source_id = ${sourceId}
  ))`;
}

/** A source may have been rebound after an upgrade. Its new consent cannot identify copies
 * retained from its account-only generation. Keep that source intact until lineage is recovered. */
async function assertSourceCopiesAttributed(db: Kysely<BrainDatabase>, source: Source) {
  if (!source.connection_id) return;
  const legacy = accountOnlyBrainCopies(source.scope_id, source.connection_id, sourceGoogleOrigin(source));
  const found = await sql`SELECT 1 FROM (${legacy}) AS c WHERE c.entity_ref IN (
    SELECT 'brain-item-' || i.id FROM brain_items i WHERE i.scope_id = ${source.scope_id}
      AND (i.source_id = ${source.id} OR i.path IN (
        SELECT ref FROM brain_source_artifacts WHERE source_id = ${source.id} AND kind = 'note'))
    UNION ALL SELECT 'brain-entity-' || id FROM brain_entities WHERE owner_id = ${source.scope_id} AND ${learnedFrom(source.id)}
    UNION ALL SELECT 'brain-' || kind || '-' || id FROM brain_source_artifacts WHERE source_id = ${source.id}
  ) LIMIT 1`.execute(db);
  if (found.rows.length) throw new BrainError("unavailable");
}

async function hasApp(db: Kysely<BrainDatabase>, app: AppSlug): Promise<boolean> {
  const found = await sql<{ found: boolean }>`SELECT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema = ${app} AND table_name = ${apps[app]} AND column_name = 'id'
  ) AS found`.execute(db);
  return found.rows[0]?.found === true;
}

export async function forgetCounts(db: Kysely<BrainDatabase>, source: Source): Promise<BrainForgetCounts> {
  return db.transaction().setIsolationLevel("repeatable read").execute(async (trx) => {
    const { id, scope_id: ownerId } = source;
    const items = await trx.selectFrom("brain_items").select((eb) => eb.fn.countAll().as("count"))
      .where("scope_id", "=", ownerId)
      .where((eb) => eb.or([
        eb("source_id", "=", id),
        eb.and([eb("google_origin", "=", true), eb("path", "in",
          eb.selectFrom("brain_source_artifacts").select("ref").where("source_id", "=", id).where("kind", "=", "note"))]),
      ])).executeTakeFirstOrThrow();
    const entities = await trx.selectFrom("brain_entities").select(["kind", sql<string>`count(*)`.as("count")])
      .where("owner_id", "=", ownerId).where(learnedFrom(id)).groupBy("kind").execute();
    const count = (kind: string) => Number(entities.find((row) => row.kind === kind)?.count ?? 0);
    let appRows = 0;
    for (const app of Object.keys(apps) as AppSlug[]) {
      if (!(await hasApp(trx, app))) continue;
      const rows = await sql<{ count: string }>`SELECT count(*) FROM ${sql.table(`${app}.${apps[app]}`)} AS app_row
        JOIN brain_source_artifacts AS a ON a.ref = app_row.id::text
        WHERE a.source_id = ${id} AND a.kind = 'app' AND a.app = ${app}`.execute(trx);
      appRows += Number(rows.rows[0]?.count ?? 0);
    }
    const reminders = await trx.selectFrom("brain_source_artifacts").select((eb) => eb.fn.countAll().as("count"))
      .where("source_id", "=", id).where("kind", "=", "reminder").executeTakeFirstOrThrow();
    const grant = await trx.selectFrom("brain_sources").select(["connection_id", "google_consent_id", "google_origin_id"]).where("id", "=", id).executeTakeFirst();
    return {
      items: Number(items.count), people: count("person"), subscriptions: count("subscription"),
      dates: count("important_date") + count("recurring"), appRows, reminders: Number(reminders.count),
      accessGrant: grant?.connection_id && (grant.google_consent_id || grant.google_origin_id) ? 1 : 0,
    };
  });
}

interface TrackedNote {
  id: string;
  ref: string;
  note_publication: "prepared" | "publishing" | "published" | null;
  note_base_etag: string | null;
  block_hash: string | null;
}

/** True when a matching learned block or its erasure marker was verified. */
async function scrubDerivedNote(vault: VaultService, note: TrackedNote, sourceId: string): Promise<boolean> {
  // The vault did not reach its publication guard. Nothing was written by this reservation.
  if (note.note_publication === "prepared") return false;
  if (!note.block_hash) throw new BrainError("conflict");
  const open = `<!-- matrix:derived source=${sourceId} -->`;
  const close = "<!-- /matrix:derived -->";
  const cleared = `<!-- matrix:source-cleared source=${sourceId} block=${note.block_hash} -->`;
  const legacyCleared = `<!-- matrix:source-cleared source=${sourceId} -->`;
  const fence = new RegExp(`${open}(?:(?!<!-- matrix:derived)[\\s\\S])*?${close}(?:\\r?\\n)?`, "g");
  for (let attempt = 0; ; attempt++) {
    let verified = false;
    let ambiguous = false;
    let allAtBase = true;
    try {
      const found = await vault.rewriteStoredNote(note.ref, (content) => {
        if (noteEtag(content) !== note.note_base_etag) allAtBase = false;
        if (content.includes(cleared) || (!note.note_publication && content.includes(legacyCleared))) verified = true;
        const remaining = content.replace(fence, (block) => {
          if (brainCopyHash(block) !== note.block_hash) return block;
          verified = true;
          return `${cleared}\n`;
        });
        // Another source's complete block is unrelated. A damaged fence or an edited block
        // may include both owner text and learned text, so retain it for reconciliation.
        if (remaining.includes(open) || remaining.replace(/<!-- matrix:derived source=[^>]+ -->(?:(?!<!-- matrix:derived)[\s\S])*?<!-- \/matrix:derived -->/g, "").includes(close)) ambiguous = true;
        return remaining;
      });
      const unpublished = note.note_publication === "publishing" &&
        (found ? allAtBase : note.note_base_etag === null);
      if (ambiguous || (!verified && !unpublished)) throw new BrainError("conflict");
      return verified;
    } catch (error: unknown) {
      if (!(error instanceof BrainNoteConflict) || attempt === 2) throw error;
    }
  }
}

export interface BrainForgetOptions {
  db: Kysely<BrainDatabase>;
  ownerId: string;
  vault: VaultService;
  recoverFileMoves(sourceId: string): Promise<{ pending: number }>;
  google?: BrainGoogleSourcesPort;
  revokeGoogle?: BrainGoogleSourcesPort["revoke"];
  now(): Date;
  publish(kind: Source["kind"], removedRevision?: number): Promise<void>;
}

export class BrainForgetWorker {
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<void>;
  private readonly lifetime = new AbortController();
  constructor(private readonly options: BrainForgetOptions) {}

  start(): void {
    this.timer = setInterval(() => this.wake(), 500);
    this.timer.unref();
    this.wake();
  }

  wake(): void {
    if (this.pending || this.lifetime.signal.aborted) return;
    this.pending = this.runDue().catch((error: unknown) => {
      if (!this.lifetime.signal.aborted) console.warn("[brain] source forget worker failed:", error instanceof Error ? error.name : typeof error);
    }).finally(() => { this.pending = undefined; });
  }

  async close(): Promise<void> {
    this.lifetime.abort();
    clearInterval(this.timer);
    await this.pending;
  }

  async begin(source: Source, revision: number): Promise<{ revision: number; undoUntil: string }> {
    if (!source.connection_id || source.status.startsWith("forget")) throw new BrainError("conflict");
    const undoUntil = new Date(this.options.now().getTime() + FORGET_UNDO_MS);
    const started = await this.options.db.updateTable("brain_sources").set({
      status: "forget_pending", forget_after: undoUntil, forget_previous_status: source.status, forget_revoke: true,
      revision: sql`revision + 1`, error_code: null,
    }).where("id", "=", source.id).where("revision", "=", revision).returning("revision").executeTakeFirst();
    if (!started) throw new BrainError("conflict");
    await this.options.publish(source.kind);
    return { revision: started.revision, undoUntil: undoUntil.toISOString() };
  }

  async undo(source: Source, revision: number): Promise<void> {
    const restored = await this.options.db.updateTable("brain_sources").set({
      status: sql`coalesce(forget_previous_status, 'consent_required')`, forget_after: null, forget_previous_status: null,
      revision: sql`revision + 1`,
    }).where("id", "=", source.id).where("status", "=", "forget_pending").where("revision", "=", revision)
      .where("forget_after", ">", this.options.now()).returning("id").executeTakeFirst();
    if (!restored) throw new BrainError("conflict");
    await this.options.publish(source.kind);
  }

  private async runDue(): Promise<void> {
    const { db, now, ownerId } = this.options;
    const at = now();
    const expired = sql<boolean>`EXISTS (
      SELECT 1 FROM google_copy_registry c
      WHERE c.owner_id = ${ownerId} AND c.kind = 'derived' AND c.entity_ref LIKE 'brain-%' AND c.state <> 'deleted'
        AND c.retention_deadline <= ${at} AND c.origins @> jsonb_build_array(jsonb_build_object('connectionId', brain_sources.google_origin_id))
    )`;
    const due = await db.selectFrom("brain_sources").selectAll().select(expired.as("retention_expired"))
      .where("scope_kind", "=", "personal").where("scope_id", "=", ownerId)
      .where((eb) => eb.or([eb("kind", "in", BrainSourceKindSchema.options), eb("retired_kind", "in", BrainSourceKindSchema.options)]))
      .where((eb) => eb.or([
        eb.and([eb("status", "in", ["forget_pending", "forgetting"]), eb("forget_after", "<=", at)]),
        eb.and([eb("status", "not in", ["forget_pending", "forgetting"]), eb("google_origin_id", "is not", null), expired]),
      ]))
      .where((eb) => eb.or([eb("forget_lease_until", "is", null), eb("forget_lease_until", "<=", at)]))
      .orderBy("forget_after").limit(2).execute();
    for (const source of due) {
      this.lifetime.signal.throwIfAborted();
      const revoke = source.status.startsWith("forget") ? source.forget_revoke : !source.retention_expired;
      await this.purge(source, this.lifetime.signal, revoke);
    }
  }

  async purgeForOrigin(command: GoogleLocalPurgeCommand, signal: AbortSignal): Promise<string[]> {
    const { db, ownerId } = this.options;
    const lifetime = AbortSignal.any([signal, this.lifetime.signal]);
    lifetime.throwIfAborted();
    const sources = await sourcesForPurge(db, command).selectAll()
      .where((eb) => eb.or([eb("kind", "in", BrainSourceKindSchema.options), eb("retired_kind", "in", BrainSourceKindSchema.options)]))
      .limit(2).execute();
    for (const source of sources) {
      if (!(await this.purge(source, lifetime, false, false))) throw new BrainError("unavailable");
    }
    const requestId = await finishBrainCopyPurge(db, ownerId, command.originId, lifetime);
    return requestId ? [requestId] : [];
  }

  private async purge(source: Source, signal: AbortSignal, revoke: boolean, settleRegistry = true): Promise<boolean> {
    const { db, now, ownerId, google } = this.options;
    const at = now();
    const locked = await db.updateTable("brain_sources").set({
      status: "forgetting", forget_after: at, forget_revoke: revoke, forget_lease_until: new Date(at.getTime() + LEASE_MS),
      revision: sql`revision + 1`, error_code: null,
    }).where("id", "=", source.id).where("revision", "=", source.revision)
      .where((eb) => eb.or([eb("forget_lease_until", "is", null), eb("forget_lease_until", "<=", at)]))
      .returningAll().executeTakeFirst();
    if (!locked) return false;
    let retryReason = "unavailable";
    let removedRevision: number | undefined;
    try {
      const { pending } = await this.options.recoverFileMoves(source.id);
      if (pending > 0) {
        retryReason = "move_pending";
        throw new BrainError("unavailable");
      }
      if (!locked.google_origin_id && !locked.google_consent_id) {
        const source = await db.selectFrom("brain_sources as s").select(sourceHasRetainedData().as("retained"))
          .where("s.id", "=", locked.id).executeTakeFirstOrThrow();
        if (source.retained) throw new BrainError("unavailable");
      }
      await assertSourceCopiesAttributed(db, locked);
      const noteFailure = await this.purgeNotes(locked, signal);
      let more = true;
      while (more) {
        more = await db.transaction().execute(async (trx) => {
          await this.renew(trx, locked, signal);
          return this.batch(trx, locked);
        });
      }
      if (revoke && source.connection_id && (source.google_consent_id || source.google_origin_id)) {
        retryReason = "access_not_revoked";
        const disconnect = google ? google.revoke.bind(google) : this.options.revokeGoogle;
        const consentId = source.google_consent_id;
        if (!disconnect || !consentId) throw new BrainError("unavailable");
        const kind = BrainSourceKindSchema.parse(source.retired_kind ?? source.kind);
        await googleCall(signal, (bounded) => disconnect({ ownerId, kind, connectionId: source.connection_id!, consentId, purpose: BRAIN_GOOGLE_PURPOSE }, bounded));
        retryReason = "unavailable";
        // A crash during receipt cleanup must resume without re-revoking a removed grant.
        await db.updateTable("brain_sources").set({ forget_revoke: false }).where("id", "=", source.id)
          .where("revision", "=", locked.revision).execute();
      }
      if (noteFailure) throw noteFailure;
      if (settleRegistry && source.connection_id) {
        const originId = sourceGoogleOrigin(source);
        if (originId) await finishBrainCopyPurge(db, ownerId, originId, signal);
      }
      const removed = await db.deleteFrom("brain_sources").where("id", "=", source.id)
        .where("revision", "=", locked.revision).returning("revision").executeTakeFirst();
      removedRevision = removed ? removed.revision + 1 : undefined;
      return Boolean(removed);
    } finally {
      await db.updateTable("brain_sources").set({
        forget_lease_until: null, forget_after: new Date(now().getTime() + RETRY_MS),
        error_code: retryReason,
      }).where("id", "=", source.id).where("revision", "=", locked.revision).execute();
      await this.options.publish(source.retired_kind ?? source.kind, removedRevision);
    }
  }

  private async renew(db: Kysely<BrainDatabase>, source: Source, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const at = this.options.now();
    const held = await db.updateTable("brain_sources").set({ forget_lease_until: new Date(at.getTime() + LEASE_MS) })
      .where("id", "=", source.id).where("revision", "=", source.revision).where("forget_lease_until", ">", at)
      .returning("id").executeTakeFirst();
    if (!held) throw new BrainError("conflict");
  }

  private async purgeNotes(source: Source, signal: AbortSignal): Promise<Error | undefined> {
    const { db, now, vault } = this.options;
    let after: string | undefined;
    let failure: Error | undefined;
    for (;;) {
      await this.renew(db, source, signal);
      let query = db.selectFrom("brain_source_artifacts as a")
        .select(["a.id", "a.ref", "a.note_publication", "a.note_base_etag", "a.write_until"])
        .select(sql<string | null>`(SELECT c.content_hash FROM google_copy_registry c
          WHERE c.owner_id = ${source.scope_id} AND c.kind = 'derived' AND c.entity_ref = 'brain-note-' || a.id)`.as("block_hash"))
        .where("a.source_id", "=", source.id).where("a.kind", "=", "note");
      if (after) query = query.where("a.id", ">", after);
      const notes = await query.orderBy("a.id").limit(NOTE_BATCH).execute();
      if (!notes.length) return failure;
      const settled: TrackedNote[] = [];
      const verified: string[] = [];
      for (const note of notes) {
        signal.throwIfAborted();
        if (note.write_until && note.write_until > now()) {
          failure ??= new BrainError("conflict");
          continue;
        }
        try {
          if (await scrubDerivedNote(vault, note, source.id)) verified.push(note.ref);
          settled.push(note);
        } catch (error: unknown) {
          failure ??= error instanceof Error ? error : new BrainError("unavailable");
        }
      }
      if (settled.length) await db.transaction().execute(async (trx) => {
        await this.renew(trx, source, signal);
        // Earlier watchers could mirror a moved note before its artifact reached this path.
        // Only a verified scrub can retire a cache entry with no receipt for this consent.
        await sql`DELETE FROM brain_items i USING brain_sources v
          WHERE v.id = i.source_id AND v.kind = 'vault' AND v.scope_kind = 'personal' AND v.scope_id = ${source.scope_id}
            AND i.scope_id = ${source.scope_id} AND i.kind = 'note' AND i.external_id = i.path
            AND i.path = ANY(${settled.map(({ ref }) => ref)}::text[])
            AND (i.path = ANY(${verified}::text[]) OR (i.google_origin AND EXISTS (
              SELECT 1 FROM google_copy_registry c WHERE c.owner_id = ${source.scope_id} AND c.kind = 'derived'
                AND c.entity_ref = 'brain-item-' || i.id AND c.origins @> ${JSON.stringify([{ connectionId: sourceGoogleOrigin(source) }])}::jsonb
            )))`.execute(trx);
        await trx.deleteFrom("brain_source_artifacts").where((eb) => eb.or(settled.map(({ id, ref }) =>
          eb.and([eb("id", "=", id), eb("ref", "=", ref)])))).execute();
      });
      after = notes.at(-1)!.id;
    }
  }

  private async batch(trx: Kysely<BrainDatabase>, source: Source): Promise<boolean> {
    const artifacts = await trx.selectFrom("brain_source_artifacts").selectAll().where("source_id", "=", source.id)
      .where("kind", "in", ["app", "reminder"]).orderBy("id").limit(FORGET_BATCH).execute();
    if (artifacts.length) {
      for (const app of Object.keys(apps) as AppSlug[]) {
        const ids = artifacts.filter((row) => row.kind === "app" && row.app === app).map((row) => row.ref);
        if (!ids.length || !(await hasApp(trx, app))) continue;
        await sql`DELETE FROM ${sql.table(`${app}.${apps[app]}`)} WHERE id::text = ANY(${ids}::text[])`.execute(trx);
        const names = artifacts.flatMap((row) => row.app === app && row.name_key ? [row.name_key] : []);
        if (names.length) await trx.deleteFrom("brain_app_links").where("app", "=", app).where("name_key", "in", names).execute();
      }
      await trx.deleteFrom("brain_source_artifacts").where("id", "in", artifacts.map((row) => row.id)).execute();
      return true;
    }
    const entities = await trx.deleteFrom("brain_entities").where("id", "in", trx.selectFrom("brain_entities").select("id")
      .where("owner_id", "=", source.scope_id).where(learnedFrom(source.id)).orderBy("id").limit(FORGET_BATCH)).executeTakeFirst();
    if (entities.numDeletedRows > 0) return true;
    const items = await trx.deleteFrom("brain_items").where("id", "in", trx.selectFrom("brain_items").select("id")
      .where("source_id", "=", source.id).orderBy("id").limit(FORGET_BATCH)).executeTakeFirst();
    return items.numDeletedRows > 0;
  }
}
