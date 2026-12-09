import { sql, type Kysely, type Selectable } from "kysely";
import { BrainSourceKindSchema } from "@matrix-os/contracts/brain";
import type { GoogleLocalPurgeCommand } from "../../google-data/purge-delivery/poller.js";
import { createGoogleProvenanceStore } from "../../google-data/provenance/index.js";
import type { BrainDatabase, BrainSourcesTable } from "../database.js";
import { BrainError } from "../errors.js";
import { BrainNoteConflict, type VaultService } from "../vault-service.js";
import { accountOnlyBrainCopies, brainCopyHash, finishBrainCopyPurge, sourceGoogleOrigin, sourceHasRetainedData, sourcesForPurge } from "./provenance.js";
import { BRAIN_GOOGLE_PURPOSE, googleCall, type BrainGoogleRevoke } from "./google.js";

export const FORGET_BATCH = 1_000;
const LEASE_MS = 30_000;
const RETRY_MS = 5_000;
const NOTE_BATCH = 25;
type Source = Selectable<BrainSourcesTable>;
const apps = { "brain-people": "people", "brain-subscriptions": "subscriptions" } as const;
type AppSlug = keyof typeof apps;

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

interface TrackedNote {
  id: string;
  ref: string;
  block_hash: string | null;
  write_until: Date | null;
}

/** A Google block is erasable only if this owner's exact-consent receipt still matches it. */
async function scrubDerivedNote(vault: VaultService, note: TrackedNote, sourceId: string): Promise<boolean> {
  const hash = note.block_hash;
  if (!hash) return false;
  const open = `<!-- matrix:derived source=${sourceId} -->`;
  const close = "<!-- /matrix:derived -->";
  const cleared = `<!-- matrix:source-cleared source=${sourceId} block=${hash} -->`;
  const fence = new RegExp(`${open}(?:(?!<!-- matrix:derived)[\\s\\S])*?${close}(?:\\r?\\n)?`, "g");
  const otherBlocks = /<!-- matrix:derived source=[^>]+ -->(?:(?!<!-- matrix:derived)[\s\S])*?<!-- \/matrix:derived -->/g;
  for (let attempt = 0; ; attempt++) {
    let unresolved = false;
    try {
      const found = await vault.rewriteStoredNote(note.ref, (content) => {
        let verified = content.includes(cleared);
        const remaining = content.replace(fence, block => {
          if (brainCopyHash(block) !== hash) return block;
          verified = true;
          return `${cleared}\n`;
        });
        // Check each live or restorable copy. A proven block in a different copy
        // cannot establish the authorship of a replacement or a broken fence.
        if (!verified || remaining.includes(open) || remaining.replace(otherBlocks, "").includes(close)) unresolved = true;
        return remaining;
      });
      return found && !unresolved;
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
  revokeGoogle?: BrainGoogleRevoke;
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
    const { db, now, ownerId } = this.options;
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
      const notesComplete = await this.purgeNotes(locked, signal);
      let more = true;
      while (more) {
        more = await db.transaction().execute(async (trx) => {
          await this.renew(trx, locked, signal);
          return this.batch(trx, locked);
        });
      }
      if (revoke && source.connection_id) {
        retryReason = "access_not_revoked";
        const disconnect = this.options.revokeGoogle;
        const consentId = source.google_consent_id;
        if (!disconnect || !consentId) throw new BrainError("unavailable");
        const kind = BrainSourceKindSchema.parse(source.retired_kind ?? source.kind);
        await googleCall(signal, (bounded) => disconnect({ ownerId, kind, connectionId: source.connection_id!, consentId, purpose: BRAIN_GOOGLE_PURPOSE }, bounded));
        retryReason = "unavailable";
        // A crash during receipt cleanup must resume without re-revoking a removed grant.
        await db.updateTable("brain_sources").set({ forget_revoke: false }).where("id", "=", source.id)
          .where("revision", "=", locked.revision).execute();
      }
      if (!notesComplete) {
        retryReason = "note_unverified";
        const originId = sourceGoogleOrigin(locked);
        if (originId) await createGoogleProvenanceStore(db).requestPurge(ownerId, originId, `brain-origin-${originId}`);
        throw new BrainError("unavailable");
      }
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

  private async purgeNotes(source: Source, signal: AbortSignal): Promise<boolean> {
    const { db, vault, now } = this.options;
    const originId = sourceGoogleOrigin(source);
    const origins = JSON.stringify([{ connectionId: originId, purpose: BRAIN_GOOGLE_PURPOSE }]);
    let cursor: string | undefined;
    let complete = true;
    for (;;) {
      await this.renew(db, source, signal);
      let query = db.selectFrom("brain_source_artifacts as a").select(["a.id", "a.ref", "a.write_until"])
        .select(sql<string | null>`(SELECT c.content_hash FROM google_copy_registry c
          WHERE c.owner_id = ${source.scope_id} AND c.kind = 'derived' AND c.entity_ref = 'brain-note-' || a.id
            AND c.origins @> ${origins}::jsonb AND c.state <> 'deleted')`.as("block_hash"))
        .where("a.source_id", "=", source.id).where("a.kind", "=", "note");
      if (cursor) query = query.where("a.id", ">", cursor);
      const notes = await query.orderBy("a.id").limit(NOTE_BATCH).execute();
      if (!notes.length) return complete;
      const verified: TrackedNote[] = [];
      for (const note of notes) {
        signal.throwIfAborted();
        if (note.write_until && note.write_until > now()) {
          complete = false;
          continue;
        }
        try {
          if (await scrubDerivedNote(vault, note, source.id)) verified.push(note);
          else complete = false;
        } catch (error: unknown) {
          // A busy or replaced file is local to this artifact. Unrelated receipts can still settle.
          if (!(error instanceof BrainError) || !["conflict", "invalid", "too_large"].includes(error.code)) throw error;
          complete = false;
        }
      }
      await db.transaction().execute(async trx => {
        await this.renew(trx, source, signal);
        // A cache with its own matching receipt can be erased even when the owner edited the file.
        // Older, untainted caches still require a verified scrub at their path.
        const cached = await sql<{ id: string }>`DELETE FROM brain_items i USING brain_sources v
          WHERE v.id = i.source_id AND v.kind = 'vault' AND v.scope_kind = 'personal' AND v.scope_id = ${source.scope_id}
            AND i.scope_id = ${source.scope_id} AND i.kind = 'note' AND i.external_id = i.path
            AND i.path = ANY(${notes.map(note => note.ref)}::text[])
            AND (i.path = ANY(${verified.map(note => note.ref)}::text[]) OR (i.google_origin AND EXISTS (
              SELECT 1 FROM google_copy_registry c
              WHERE c.owner_id = i.scope_id AND c.kind = 'derived' AND c.entity_ref = 'brain-item-' || i.id
                AND c.origins @> ${origins}::jsonb AND c.state <> 'deleted'
                AND c.content_hash = encode(sha256(convert_to(i.content_hash, 'UTF8')), 'hex')
            ))) RETURNING i.id`.execute(trx);
        if (verified.length) {
          const removed = await trx.deleteFrom("brain_source_artifacts").where("source_id", "=", source.id)
            .where(eb => eb.or(verified.map(note => eb.and([eb("id", "=", note.id), eb("ref", "=", note.ref)]))))
            .returning("id").execute();
          if (removed.length !== verified.length) throw new BrainError("conflict");
        }
        const erasedRefs = [...cached.rows.map(row => "brain-item-" + row.id), ...verified.map(note => "brain-note-" + note.id)];
        if (originId && erasedRefs.length) {
          await finishBrainCopyPurge(trx, source.scope_id, originId, signal, erasedRefs);
        }
      });
      cursor = notes.at(-1)!.id;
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
