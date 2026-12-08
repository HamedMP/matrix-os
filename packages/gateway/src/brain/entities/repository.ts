import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import {
  BrainEntityKindSchema, BrainEntitySchema, BrainEvidenceSchema, BRAIN_ENTITY_EVIDENCE_MAX, BRAIN_ENTITY_KINDS, BRAIN_ONBOARDING_REVIEWED_MAX, type BrainEntity, type BrainEntityCorrection, type BrainEntityKind, type BrainEntityStatus,
  type BrainSubscriptionTotals,
} from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "../database.js";
import { BrainError } from "../errors.js";
import { BrainNoteConflict, type VaultService } from "../vault-service.js";
import { personFileName } from "../onboarding/person-notes.js";
import { addPersonToApp, addSubscriptionToApp, appNameKey, type AppSlug } from "../onboarding/seed-apps.js";
import { subscriptionTotals, type SubscriptionData } from "../extract/subscriptions.js";
import { brainCopyHash, brainParentBindings, registerBrainCopy, requireBrainSource } from "../sources/provenance.js";
import { writeGooglePersonNote } from "../sources/derived-note.js";
import type { ExtractedEntity } from "../extract/types.js";

export class BrainEntityConflict extends BrainError {
  constructor(readonly current: BrainEntity | null) {
    super("conflict");
  }
}

const LIST_MAX = 500;
/** Candidates one "Looks right" confirms; the rest stay candidates for the next call. */
export const CONFIRM_BATCH = 1_000;
/** Reviewed candidates one "Looks right" may confirm (the contract's bound). */
export const CONFIRM_REVIEWED_MAX = BRAIN_ONBOARDING_REVIEWED_MAX;

export interface BrainConfirmResult {
  counts: Record<BrainEntityKind, number>;
  confirmed: BrainEntity[];
}
const UPSERT_BATCH = 200;

type Row = { google_source_id?: string | null; id: string; kind: string; status: string; data: unknown; evidence: unknown; revision: number };

const CursorSchema = z.tuple([BrainEntityKindSchema, z.string().min(1).max(400)]);
function encodeCursor(kind: string, key: string): string {
  return Buffer.from(JSON.stringify([kind, key]), "utf8").toString("base64url");
}
function decodeCursor(cursor: string): { kind: BrainEntityKind; key: string } {
  try {
    const [kind, key] = CursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    return { kind, key };
  } catch (error: unknown) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) throw new BrainError("invalid");
    throw error;
  }
}

function toEvidence(row: { evidence: unknown }): string[] {
  return z.array(BrainEvidenceSchema).max(BRAIN_ENTITY_EVIDENCE_MAX).parse(row.evidence).map(({ itemId }) => itemId);
}

function toEntity(row: Row): BrainEntity {
  const parse = (value: unknown) => (typeof value === "string" ? JSON.parse(value) as unknown : value);
  return BrainEntitySchema.parse({ id: row.id, kind: row.kind, status: row.status, data: parse(row.data), evidence: parse(row.evidence), revision: row.revision });
}

const readableEntity = sql<boolean>`(brain_entities.google_source_id IS NULL OR EXISTS (
  SELECT 1 FROM google_copy_registry c WHERE c.owner_id = brain_entities.owner_id
    AND c.kind = 'derived' AND c.entity_ref = 'brain-entity-' || brain_entities.id::text
    AND c.state = 'active' AND c.retention_deadline > now()
))`;

/**
 * brain_entities: candidates from the extractors, confirmed or dismissed by the owner (O-4).
 * Reruns update candidates in place by key; confirmed and dismissed entities are never touched by
 * extraction, so a dismissed one never comes back and a confirmed one keeps the owner's version.
 */
export type BrainEntityChange = { kind: BrainEntityKind; change: "learned" | "confirmed" | "dismissed" | "updated"; count: number };

export class BrainEntityRepository {
  constructor(
    private readonly db: Kysely<BrainDatabase>,
    private readonly vault: VaultService | null,
    /** Publishes brain.entity.changed after a commit; a failure is logged, never fails the request. */
    private readonly onChanged: (ownerId: string, change: BrainEntityChange) => Promise<unknown> = async () => undefined,
  ) {}

  private async publish(ownerId: string, changes: readonly BrainEntityChange[]): Promise<void> {
    for (const change of changes) {
      if (change.count <= 0) continue;
      try {
        await this.onChanged(ownerId, change);
      } catch (error: unknown) {
        console.warn("[brain] entity event failed:", error instanceof Error ? error.name : typeof error);
      }
    }
  }

  async upsertCandidates(
    ownerId: string, entities: ReadonlyArray<ExtractedEntity<BrainEntityKind, unknown>>,
    googleSourceId?: string, signal?: AbortSignal,
  ): Promise<number> {
    if (googleSourceId && !this.db.isTransaction) {
      return this.db.transaction().execute((trx) => new BrainEntityRepository(trx, null).upsertCandidates(ownerId, entities, googleSourceId, signal));
    }
    let written = 0;
    const learned = new Map<BrainEntityKind, number>();
    for (let i = 0; i < entities.length; i += UPSERT_BATCH) {
      signal?.throwIfAborted();
      const rows = entities.slice(i, i + UPSERT_BATCH).map((entity) => {
        // Validated against the shared schema before anything is stored.
        BrainEntitySchema.parse({ id: "00000000-0000-4000-8000-000000000000", kind: entity.kind, status: "candidate", data: entity.data, evidence: entity.evidence.slice(-BRAIN_ENTITY_EVIDENCE_MAX), revision: 1 });
        return {
          owner_id: ownerId, kind: entity.kind, key: entity.key, data: JSON.stringify(entity.data),
          evidence: JSON.stringify(entity.evidence.slice(-BRAIN_ENTITY_EVIDENCE_MAX)), google_source_id: googleSourceId ?? null,
        };
      });
      const result = await this.db.insertInto("brain_entities").values(rows)
        .onConflict((oc) => oc.columns(["owner_id", "key"]).doUpdateSet({
          data: sql`excluded.data`, evidence: sql`excluded.evidence`, google_source_id: sql`excluded.google_source_id`, revision: sql`brain_entities.revision + 1`, updated_at: sql`now()`,
        }).where("brain_entities.status", "=", "candidate").where("brain_entities.owner_edited", "=", false)
          .where("brain_entities.deleted_at", "is", null)
          .where(sql<boolean>`(brain_entities.google_source_id IS NULL OR brain_entities.google_source_id = excluded.google_source_id)`).where(sql<boolean>`(brain_entities.data, brain_entities.evidence, brain_entities.google_source_id)
          IS DISTINCT FROM (excluded.data, excluded.evidence, excluded.google_source_id)`))
        .returning(["id", "kind", "data", "evidence"]).execute();
      written += result.length;
      const evidence = googleSourceId ? result.map(toEvidence) : [];
      const parents = evidence.length ? await brainParentBindings(this.db, ownerId, "item", evidence.flat()) : null;
      for (const [index, row] of result.entries()) {
        signal?.throwIfAborted();
        if (parents) {
          const bindings = evidence[index]!.flatMap((id) => parents.get(id) ?? []);
          await registerBrainCopy(this.db, ownerId, "entity", row.id, brainCopyHash(JSON.stringify([row.data, row.evidence])), bindings);
        }
        learned.set(row.kind, (learned.get(row.kind) ?? 0) + 1);
      }
    }
    await this.publish(ownerId, [...learned].map(([kind, count]) => ({ kind, change: "learned" as const, count })));
    return written;
  }

  async list(ownerId: string, filter: { kind?: BrainEntityKind; status?: BrainEntityStatus } = {}): Promise<BrainEntity[]> {
    let query = this.db.selectFrom("brain_entities").select(["id", "kind", "status", "data", "evidence", "revision"])
      .where("owner_id", "=", ownerId).where("deleted_at", "is", null).where(readableEntity);
    if (filter.kind) query = query.where("kind", "=", filter.kind);
    if (filter.status) query = query.where("status", "=", filter.status);
    const rows = await query.orderBy("kind").orderBy("key").limit(LIST_MAX).execute();
    return rows.map(toEntity);
  }

  /**
   * One bounded page in a stable order (kind, then key; the key is unique per owner), so a client
   * can walk every candidate before "Looks right". The cursor is opaque: the last row's position.
   */
  async listPage(ownerId: string, filter: { kind?: BrainEntityKind; status?: BrainEntityStatus; limit?: number; cursor?: string } = {}): Promise<{ entities: BrainEntity[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(filter.limit ?? LIST_MAX, 1), LIST_MAX);
    const after = filter.cursor ? decodeCursor(filter.cursor) : null;
    let query = this.db.selectFrom("brain_entities").select(["id", "kind", "status", "data", "evidence", "revision", "key"])
      .where("owner_id", "=", ownerId).where("deleted_at", "is", null).where(readableEntity);
    if (filter.kind) query = query.where("kind", "=", filter.kind);
    if (filter.status) query = query.where("status", "=", filter.status);
    if (after) query = query.where(sql<boolean>`(kind, key) > (${after.kind}, ${after.key})`);
    const rows = await query.orderBy("kind").orderBy("key").limit(limit + 1).execute();
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return { entities: page.map(toEntity), nextCursor: rows.length > limit && last ? encodeCursor(last.kind, last.key) : null };
  }

  /**
   * Confirmed subscriptions, totalled per currency (A-1). The totals are computed from Brain's
   * entities (brain_entities), never from the Subscriptions app's table: an edit made in the app
   * to a row Brain copied there does not change these totals. While Brain holds the only copy
   * (no app row), a correction here does.
   */
  async subscriptionTotals(ownerId: string): Promise<BrainSubscriptionTotals> {
    // Aggregated in SQL over every confirmed subscription (not the display-capped list).
    const groups = await sql<{ currency: string; cadence: string; total: string | number }>`
      SELECT data->>'currency' AS currency, data->>'cadence' AS cadence, sum((data->>'amountMinor')::bigint) AS total
      FROM brain_entities
      WHERE owner_id = ${ownerId} AND kind = 'subscription' AND status = 'confirmed' AND deleted_at IS NULL
        AND data->>'currency' IS NOT NULL AND data->>'amountMinor' IS NOT NULL AND ${readableEntity}
      GROUP BY 1, 2`.execute(this.db);
    return subscriptionTotals(groups.rows.map((row) => ({ currency: row.currency, cadence: row.cadence as SubscriptionData["cadence"], amountMinor: Number(row.total) })));
  }

  /**
   * Confirm or dismiss, revision-checked in the UPDATE. Confirming a person also creates
   * `People/<Name>.md` in the same transaction when it is missing (never overwriting the person's own
   * note); a failed note write rolls the confirmation back.
   */
  async decide(ownerId: string, id: string, decision: "confirm" | "dismiss", baseRevision: number): Promise<BrainEntity> {
    const updated = await this.db.transaction().execute(async (trx) => {
      await this.lockGoogleSources(trx, ownerId);
      const row = await trx.updateTable("brain_entities")
        .set({ status: decision === "confirm" ? "confirmed" : "dismissed", revision: sql`revision + 1`, updated_at: sql`now()` })
        .where("id", "=", id).where("owner_id", "=", ownerId).where("revision", "=", baseRevision).where("deleted_at", "is", null)
        .returning(["id", "kind", "status", "data", "evidence", "revision", "google_source_id"]).executeTakeFirst();
      if (!row) return null;
      const entity = toEntity(row);
      if (decision === "confirm") await this.addToApps(trx, ownerId, entity, row.google_source_id);
      return entity;
    });
    if (updated) {
      if (decision === "confirm") await this.writeNotes(ownerId, [updated]);
      await this.publish(ownerId, [{ kind: updated.kind, change: decision === "confirm" ? "confirmed" : "dismissed", count: 1 }]);
      return updated;
    }
    const current = await this.db.selectFrom("brain_entities").select(["id", "kind", "status", "data", "evidence", "revision"])
      .where("id", "=", id).where("owner_id", "=", ownerId).where("deleted_at", "is", null).executeTakeFirst();
    if (!current) throw new BrainError("not_found");
    throw new BrainEntityConflict(toEntity(current));
  }

  /**
   * "Looks right" (O-4): every remaining candidate is confirmed in one transaction, with its person
   * note and app row; dismissed entities stay dismissed. Returns how many of each kind.
   */
  async confirmCandidates(ownerId: string): Promise<Record<BrainEntityKind, number>> {
    const result = await this.db.transaction().execute((trx) => this.confirmBatch(trx, ownerId));
    await this.afterConfirmed(ownerId, result);
    return result.counts;
  }

  /**
   * "Looks right" (O-4): confirms exactly the candidates the owner reviewed, each only at the
   * revision they saw, inside the caller's transaction (so the confirmations and the session move
   * commit together). A candidate added or changed since, another owner's entity, or one already
   * decided is left as it is. Bounded by the request (at most 2,000). Call `afterConfirmed` once
   * the transaction commits.
   */
  async confirmReviewedIn(trx: Kysely<BrainDatabase>, ownerId: string, reviewed: ReadonlyArray<{ id: string; revision: number }>): Promise<BrainConfirmResult> {
    const result: BrainConfirmResult = { counts: { person: 0, subscription: 0, important_date: 0, recurring: 0 }, confirmed: [] };
    if (reviewed.length === 0) return result;
    if (reviewed.length > CONFIRM_REVIEWED_MAX) throw new BrainError("invalid");
    await this.lockGoogleSources(trx, ownerId);
    const rows = await sql<Row>`
      UPDATE brain_entities AS e SET status = 'confirmed', revision = e.revision + 1, updated_at = now()
      FROM jsonb_to_recordset(${JSON.stringify(reviewed.map((entry) => ({ id: entry.id, revision: entry.revision })))}::jsonb) AS r(id uuid, revision integer)
      WHERE e.id = r.id AND e.revision = r.revision AND e.owner_id = ${ownerId} AND e.status = 'candidate' AND e.deleted_at IS NULL
      RETURNING e.id, e.kind, e.status, e.data, e.evidence, e.revision, e.google_source_id`.execute(trx);
    for (const row of rows.rows) {
      const entity = toEntity(row);
      result.counts[entity.kind] += 1;
      result.confirmed.push(entity);
      await this.addToApps(trx, ownerId, entity, row.google_source_id);
    }
    return result;
  }

  /** After the commit: person notes (outside any transaction) and the change events. */
  async afterConfirmed(ownerId: string, result: BrainConfirmResult): Promise<{ created: number; failed: number }> {
    const notes = await this.writeNotes(ownerId, result.confirmed);
    await this.publish(ownerId, BRAIN_ENTITY_KINDS.map((kind) => ({ kind, change: "confirmed" as const, count: result.counts[kind] })));
    return notes;
  }

  async retryPersonNotes(ownerId: string, ids: readonly string[]): Promise<{ created: number; failed: number }> {
    if (!ids.length) return { created: 0, failed: 0 };
    const pending = await this.db.selectFrom("brain_entities").select(["id", "kind", "status", "data", "evidence", "revision"])
      .where("owner_id", "=", ownerId).where("id", "in", ids).where("kind", "=", "person")
      .where("status", "=", "confirmed").where("note_path", "is", null).where("deleted_at", "is", null).execute();
    return this.writeNotes(ownerId, pending.map(toEntity));
  }

  /** Runs `work` in one transaction on Brain's database. */
  transaction<T>(work: (trx: Kysely<BrainDatabase>) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(work);
  }

  /** One bounded batch, locked, so every confirmed row also gets its app row. */
  private async confirmBatch(trx: Kysely<BrainDatabase>, ownerId: string): Promise<BrainConfirmResult> {
    const result: BrainConfirmResult = { counts: { person: 0, subscription: 0, important_date: 0, recurring: 0 }, confirmed: [] };
    await this.lockGoogleSources(trx, ownerId);
    const batch = await trx.selectFrom("brain_entities").select("id")
      .where("owner_id", "=", ownerId).where("status", "=", "candidate").where("deleted_at", "is", null)
      .orderBy("created_at").limit(CONFIRM_BATCH).forUpdate().execute();
    if (batch.length === 0) return result;
    const rows = await trx.updateTable("brain_entities")
      .set({ status: "confirmed", revision: sql`revision + 1`, updated_at: sql`now()` })
      .where("id", "in", batch.map((row) => row.id)).where("status", "=", "candidate")
      .returning(["id", "kind", "status", "data", "evidence", "revision", "google_source_id"]).execute();
    for (const row of rows) {
      const entity = toEntity(row);
      result.counts[entity.kind] += 1;
      result.confirmed.push(entity);
      await this.addToApps(trx, ownerId, entity, row.google_source_id);
    }
    return result;
  }

  private async lockGoogleSources(trx: Kysely<BrainDatabase>, ownerId: string): Promise<void> {
    await trx.selectFrom("brain_sources").select("id").where("scope_kind", "=", "personal")
      .where("scope_id", "=", ownerId).where("kind", "in", ["gmail", "calendar"]).orderBy("id").forShare().execute();
  }

  private async addToApps(trx: Kysely<BrainDatabase>, ownerId: string, entity: BrainEntity, sourceId?: string | null): Promise<void> {
    if (sourceId) await requireBrainSource(trx, ownerId, sourceId);
    const track = sourceId ? async (app: AppSlug, appId: string) => {
      const parents = await brainParentBindings(trx, ownerId, "entity", [entity.id]);
      const artifact = await trx.insertInto("brain_source_artifacts")
        .values({ source_id: sourceId, kind: "app", ref: appId, app,
          name_key: entity.kind === "person" || entity.kind === "subscription" ? appNameKey(entity.data.name) : null,
        }).returning("id").executeTakeFirstOrThrow();
      await registerBrainCopy(trx, ownerId, "app", artifact.id, brainCopyHash(JSON.stringify(entity.data)), parents.get(entity.id)!);
    } : undefined;
    if (entity.kind === "person") await addPersonToApp(trx, entity.data, track);
    if (entity.kind === "subscription") await addSubscriptionToApp(trx, entity.data, track);
  }

  /**
   * Person notes are written after the commit: a vault save triggers index work that needs its own pool
   * connection, so it must not wait inside an open transaction. Create-only, so a retry is harmless; a
   * failed write is reported to onboarding and the confirmation stands.
   */
  private async writeNotes(ownerId: string, entities: readonly BrainEntity[]): Promise<{ created: number; failed: number }> {
    let created = 0;
    let failed = 0;
    for (const entity of entities) {
      if (entity.kind !== "person" || !personFileName(entity.data.name)) continue;
      try {
        const row = await this.db.selectFrom("brain_entities").select("google_source_id")
          .where("id", "=", entity.id).where("owner_id", "=", ownerId).where("status", "=", "confirmed")
          .where("note_path", "is", null).where("deleted_at", "is", null).executeTakeFirst();
        if (!row) continue;
        const notePath = row.google_source_id && this.vault
          ? await writeGooglePersonNote(this.db, this.vault, ownerId, row.google_source_id, entity.id, entity.data.name, entity.data.relation)
          : await this.writePersonNote(entity.data.name, entity.data.relation);
        if (!notePath) { failed++; continue; }
        const saved = await this.db.updateTable("brain_entities").set({ note_path: notePath })
          .where("id", "=", entity.id).where("owner_id", "=", ownerId).where("note_path", "is", null)
          .where("deleted_at", "is", null).returning("id").executeTakeFirst();
        if (saved) created++;
      } catch (error: unknown) {
        failed++;
        console.warn("[brain] person note failed:", error instanceof Error ? error.name : typeof error);
      }
    }
    return { created, failed };
  }

  /**
   * An owner correction (C5): the request names the kind and carries that kind's data (validated at
   * the route boundary); the UPDATE checks the revision and requires the row to be of that kind.
   * Dismissed entities cannot be edited.
   */
  async update(ownerId: string, id: string, correction: BrainEntityCorrection, baseRevision: number): Promise<BrainEntity> {
    const { kind, data } = correction;
    const current = await this.db.selectFrom("brain_entities").select(["id", "kind", "status", "data", "evidence", "revision"])
      .where("id", "=", id).where("owner_id", "=", ownerId).where("deleted_at", "is", null).executeTakeFirst();
    if (!current) throw new BrainError("not_found");
    if (current.kind !== kind) throw new BrainError("invalid");
    if (current.status === "dismissed") throw new BrainError("invalid");
    // A confirmed person or subscription is edited in its personal app once that app holds a copy
    // (a brain_app_links row for the name). Without one (the app has no table, so confirming made
    // no row) Brain's entity is the only copy and stays correctable here. Dates and recurring
    // events never have an app copy.
    const stored = toEntity(current);
    const app: AppSlug | null = current.status !== "confirmed" ? null : stored.kind === "person" ? "brain-people" : stored.kind === "subscription" ? "brain-subscriptions" : null;
    const nameKey = app && (stored.kind === "person" || stored.kind === "subscription") ? appNameKey(stored.data.name) : null;
    const next = toEntity({ ...current, data });
    let update = this.db.updateTable("brain_entities")
      .set({ data: JSON.stringify(next.data), owner_edited: true, revision: sql`revision + 1`, updated_at: sql`now()` })
      .where("id", "=", id).where("owner_id", "=", ownerId).where("revision", "=", baseRevision).where("deleted_at", "is", null).where("status", "=", current.status).where("kind", "=", kind);
    // Checked in the write itself, so a copy made by a concurrent confirmation is never bypassed.
    if (app && nameKey !== null) update = update.where(sql<boolean>`NOT EXISTS (SELECT 1 FROM brain_app_links WHERE app = ${app} AND name_key = ${nameKey})`);
    const row = await update.returning(["id", "kind", "status", "data", "evidence", "revision"]).executeTakeFirst();
    if (!row) {
      if (app && nameKey !== null) {
        const link = await this.db.selectFrom("brain_app_links").select("name_key").where("app", "=", app).where("name_key", "=", nameKey).executeTakeFirst();
        if (link) throw new BrainError("invalid"); // the app holds the copy: edit it there
      }
      throw new BrainEntityConflict(stored);
    }
    const entity = toEntity(row);
    await this.publish(ownerId, [{ kind: entity.kind, change: "updated", count: 1 }]);
    return entity;
  }

  private async writePersonNote(name: string, relation: string | null): Promise<string | null> {
    const file = personFileName(name);
    if (!file || !this.vault) return null;
    const path = `People/${file}`;
    const content = [
      `# ${name}`, "",
      "<!-- matrix:derived source=brain -->",
      ...(relation ? [`- Relation: ${relation}`] : []),
      "- Learned from mail you sent",
      "<!-- /matrix:derived -->", "",
      "## Notes", "",
    ].join("\n");
    try {
      await this.vault.write({ path, content, baseEtag: null });
    } catch (error: unknown) {
      if (!(error instanceof BrainNoteConflict)) throw error; // the person already has a note: keep theirs
    }
    return path;
  }
}
