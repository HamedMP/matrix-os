import { sql, type Kysely } from "kysely";
import {
  BrainEntitySchema, BRAIN_ENTITY_EVIDENCE_MAX, BRAIN_ENTITY_KINDS, type BrainEntity, type BrainEntityKind, type BrainEntityStatus,
  type BrainSubscriptionTotals,
} from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "../database.js";
import { BrainError } from "../errors.js";
import { BrainNoteConflict, type VaultService } from "../vault-service.js";
import { personFileName } from "../onboarding/person-notes.js";
import { addPersonToApp, addSubscriptionToApp } from "../onboarding/seed-apps.js";
import { subscriptionTotals, type SubscriptionData } from "../extract/subscriptions.js";
import type { ExtractedEntity } from "../extract/types.js";

export class BrainEntityConflict extends BrainError {
  constructor(readonly current: BrainEntity | null) {
    super("conflict");
  }
}

const LIST_MAX = 500;
/** Candidates one "Looks right" confirms; the rest stay candidates for the next call. */
export const CONFIRM_BATCH = 1_000;
/** Batches one "Looks right" may confirm (50,000 entities) before it answers capacity. */
export const CONFIRM_MAX_BATCHES = 50;

export interface BrainConfirmResult {
  counts: Record<BrainEntityKind, number>;
  confirmed: BrainEntity[];
}
const UPSERT_BATCH = 200;

type Row = { id: string; kind: string; status: string; data: unknown; evidence: unknown; revision: number };

function toEntity(row: Row): BrainEntity {
  const parse = (value: unknown) => (typeof value === "string" ? JSON.parse(value) as unknown : value);
  return BrainEntitySchema.parse({ id: row.id, kind: row.kind, status: row.status, data: parse(row.data), evidence: parse(row.evidence), revision: row.revision });
}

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

  async upsertCandidates(ownerId: string, entities: ReadonlyArray<ExtractedEntity<BrainEntityKind, unknown>>): Promise<number> {
    let written = 0;
    const learned = new Map<BrainEntityKind, number>();
    for (let i = 0; i < entities.length; i += UPSERT_BATCH) {
      const rows = entities.slice(i, i + UPSERT_BATCH).map((entity) => {
        // Validated against the shared schema before anything is stored.
        BrainEntitySchema.parse({ id: "00000000-0000-4000-8000-000000000000", kind: entity.kind, status: "candidate", data: entity.data, evidence: entity.evidence.slice(-BRAIN_ENTITY_EVIDENCE_MAX), revision: 1 });
        return { owner_id: ownerId, kind: entity.kind, key: entity.key, data: JSON.stringify(entity.data), evidence: JSON.stringify(entity.evidence.slice(-BRAIN_ENTITY_EVIDENCE_MAX)) };
      });
      const result = await this.db.insertInto("brain_entities").values(rows)
        .onConflict((oc) => oc.columns(["owner_id", "key"]).doUpdateSet({
          data: sql`excluded.data`, evidence: sql`excluded.evidence`, revision: sql`brain_entities.revision + 1`, updated_at: sql`now()`,
        }).where("brain_entities.status", "=", "candidate").where("brain_entities.owner_edited", "=", false).where("brain_entities.deleted_at", "is", null).where(sql<boolean>`(brain_entities.data, brain_entities.evidence) IS DISTINCT FROM (excluded.data, excluded.evidence)`))
        .returning(["id", "kind"]).execute();
      written += result.length;
      for (const row of result) learned.set(row.kind, (learned.get(row.kind) ?? 0) + 1);
    }
    await this.publish(ownerId, [...learned].map(([kind, count]) => ({ kind, change: "learned" as const, count })));
    return written;
  }

  async list(ownerId: string, filter: { kind?: BrainEntityKind; status?: BrainEntityStatus } = {}): Promise<BrainEntity[]> {
    let query = this.db.selectFrom("brain_entities").select(["id", "kind", "status", "data", "evidence", "revision"])
      .where("owner_id", "=", ownerId).where("deleted_at", "is", null);
    if (filter.kind) query = query.where("kind", "=", filter.kind);
    if (filter.status) query = query.where("status", "=", filter.status);
    const rows = await query.orderBy("kind").orderBy("key").limit(LIST_MAX).execute();
    return rows.map(toEntity);
  }

  /** Confirmed subscriptions, totalled per currency (A-1). */
  async subscriptionTotals(ownerId: string): Promise<BrainSubscriptionTotals> {
    // Aggregated in SQL over every confirmed subscription (not the display-capped list).
    const groups = await sql<{ currency: string; cadence: string; total: string | number }>`
      SELECT data->>'currency' AS currency, data->>'cadence' AS cadence, sum((data->>'amountMinor')::bigint) AS total
      FROM brain_entities
      WHERE owner_id = ${ownerId} AND kind = 'subscription' AND status = 'confirmed' AND deleted_at IS NULL
        AND data->>'currency' IS NOT NULL AND data->>'amountMinor' IS NOT NULL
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
      const row = await trx.updateTable("brain_entities")
        .set({ status: decision === "confirm" ? "confirmed" : "dismissed", revision: sql`revision + 1`, updated_at: sql`now()` })
        .where("id", "=", id).where("owner_id", "=", ownerId).where("revision", "=", baseRevision).where("deleted_at", "is", null)
        .returning(["id", "kind", "status", "data", "evidence", "revision"]).executeTakeFirst();
      if (!row) return null;
      const entity = toEntity(row);
      if (decision === "confirm") await this.addToApps(trx, entity);
      return entity;
    });
    if (updated) {
      if (decision === "confirm") await this.writeNotes([updated]);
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
   * Every remaining candidate, in bounded batches, inside the caller's transaction (so "Looks right"
   * commits the confirmations and the session move together). Past the bound nothing is committed:
   * it throws `capacity`. Call `afterConfirmed` once the transaction commits.
   */
  async confirmAllIn(trx: Kysely<BrainDatabase>, ownerId: string): Promise<BrainConfirmResult> {
    const total: BrainConfirmResult = { counts: { person: 0, subscription: 0, important_date: 0, recurring: 0 }, confirmed: [] };
    for (let batch = 0; batch < CONFIRM_MAX_BATCHES; batch++) {
      const result = await this.confirmBatch(trx, ownerId);
      if (result.confirmed.length === 0) return total;
      for (const kind of BRAIN_ENTITY_KINDS) total.counts[kind] += result.counts[kind];
      total.confirmed.push(...result.confirmed);
    }
    throw new BrainError("capacity");
  }

  /** After the commit: person notes (outside any transaction) and the change events. */
  async afterConfirmed(ownerId: string, result: BrainConfirmResult): Promise<void> {
    await this.writeNotes(result.confirmed);
    await this.publish(ownerId, BRAIN_ENTITY_KINDS.map((kind) => ({ kind, change: "confirmed" as const, count: result.counts[kind] })));
  }

  /** Runs `work` in one transaction on Brain's database. */
  transaction<T>(work: (trx: Kysely<BrainDatabase>) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(work);
  }

  /** One bounded batch, locked, so every confirmed row also gets its app row. */
  private async confirmBatch(trx: Kysely<BrainDatabase>, ownerId: string): Promise<BrainConfirmResult> {
    const result: BrainConfirmResult = { counts: { person: 0, subscription: 0, important_date: 0, recurring: 0 }, confirmed: [] };
    const batch = await trx.selectFrom("brain_entities").select("id")
      .where("owner_id", "=", ownerId).where("status", "=", "candidate").where("deleted_at", "is", null)
      .orderBy("created_at").limit(CONFIRM_BATCH).forUpdate().execute();
    if (batch.length === 0) return result;
    const rows = await trx.updateTable("brain_entities")
      .set({ status: "confirmed", revision: sql`revision + 1`, updated_at: sql`now()` })
      .where("id", "in", batch.map((row) => row.id)).where("status", "=", "candidate")
      .returning(["id", "kind", "status", "data", "evidence", "revision"]).execute();
    for (const row of rows) {
      const entity = toEntity(row);
      result.counts[entity.kind] += 1;
      result.confirmed.push(entity);
      await this.addToApps(trx, entity);
    }
    return result;
  }

  /** What confirming adds outside the row: the person's note (created only when missing) and the app rows. */
  private async addToApps(trx: Kysely<BrainDatabase>, entity: BrainEntity): Promise<void> {
    if (entity.kind === "person") await addPersonToApp(trx, entity.data);
    if (entity.kind === "subscription") await addSubscriptionToApp(trx, entity.data);
  }

  /**
   * Person notes are written after the commit: a vault save triggers index work that needs its own pool
   * connection, so it must not wait inside an open transaction. Create-only, so a retry is harmless; a
   * failed write is logged and the confirmation stands (the person can add the note by hand).
   */
  private async writeNotes(entities: readonly BrainEntity[]): Promise<void> {
    if (!this.vault) return;
    for (const entity of entities) {
      if (entity.kind !== "person") continue;
      try {
        const notePath = await this.writePersonNote(entity.data.name, entity.data.relation);
        if (notePath) await this.db.updateTable("brain_entities").set({ note_path: notePath }).where("id", "=", entity.id).execute();
      } catch (error: unknown) {
        console.warn("[brain] person note failed:", error instanceof Error ? error.name : typeof error);
      }
    }
  }

  /**
   * An owner correction (C5): the new data is validated against the entity's kind and written with
   * the revision check in the UPDATE. Dismissed entities cannot be edited.
   */
  async update(ownerId: string, id: string, data: Record<string, unknown>, baseRevision: number): Promise<BrainEntity> {
    const current = await this.db.selectFrom("brain_entities").select(["id", "kind", "status", "data", "evidence", "revision"])
      .where("id", "=", id).where("owner_id", "=", ownerId).where("deleted_at", "is", null).executeTakeFirst();
    if (!current) throw new BrainError("not_found");
    // People and subscriptions are corrected while they are candidates; once confirmed, the copy in the
    // personal app is the one to edit. Dates and recurring events have no app copy and stay correctable.
    if (current.status === "dismissed") throw new BrainError("invalid");
    const appCopied = current.kind === "person" || current.kind === "subscription";
    if (appCopied && current.status !== "candidate") throw new BrainError("invalid");
    const next = toEntity({ ...current, data });
    const row = await this.db.updateTable("brain_entities")
      .set({ data: JSON.stringify(next.data), owner_edited: true, revision: sql`revision + 1`, updated_at: sql`now()` })
      .where("id", "=", id).where("owner_id", "=", ownerId).where("revision", "=", baseRevision).where("deleted_at", "is", null).where("status", "=", current.status)
      .returning(["id", "kind", "status", "data", "evidence", "revision"]).executeTakeFirst();
    if (!row) throw new BrainEntityConflict(toEntity(current));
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
