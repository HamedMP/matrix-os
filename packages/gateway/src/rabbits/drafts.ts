import { randomBytes } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import {
  HatchDraftPayloadSchema, RABBIT_DRAFT_CAP, RABBIT_DRAFT_TTL_MS,
  type HatchDraft, type HatchDraftPayload, type HatchStep,
} from "@matrix-os/contracts/rabbits";
import { managedCustomHatchRequestId, managedCustomOperationRequestId } from "../bots/custom-creation-authority.js";
import { RabbitError } from "./errors.js";

interface DraftRow {
  draft_id: string; step: HatchStep; source: HatchDraft["source"]; payload: unknown; revision: number | string;
  hatched_rabbit_id: string | null; hatch_request_id: string | null; template_id: string | null;
  created_at: Date | string; updated_at: Date | string; expires_at: Date | string;
}

const COLUMNS = sql`draft_id, step, source, payload, revision, hatched_rabbit_id, hatch_request_id, template_id, created_at, updated_at, expires_at`;
const iso = (value: Date | string) => new Date(value).toISOString();
/** One sweep looks at up to this many expired drafts still held by a claim; the next sweep continues from the start. */
const SWEEP_CLAIMED_PAGE = 100;
const SWEEP_CLAIMED_PAGES = 20;
/**
 * A draft that can still be read: not expired, or held by a hatch that has not finished. A held draft outlives its
 * expiry because it is the only way to finish (or learn about) the rabbit that hatch reserved; the sweep removes it
 * once nothing is reserved any more.
 */
const readable = (at: string) => sql`(expires_at > ${at} OR (hatch_request_id IS NOT NULL AND hatched_rabbit_id IS NULL))`;
/**
 * An unfinished draft: readable and not hatched. The cap counts exactly the drafts the list returns, so an
 * interrupted hatch that outlived its expiry takes a slot for as long as the owner can still resume it.
 */
const unfinished = (at: string) => sql`(hatched_rabbit_id IS NULL AND ${readable(at)})`;

type StoredDraft = HatchDraft & { hatchRequestId: string | null; templateId: string | null };

function toDraft(row: DraftRow): StoredDraft {
  const payload = HatchDraftPayloadSchema.safeParse(row.payload);
  return {
    draftId: row.draft_id, step: row.step, source: row.source, payload: payload.success ? payload.data : {},
    revision: Number(row.revision), hatchedRabbitId: row.hatched_rabbit_id, hatchRequestId: row.hatch_request_id,
    templateId: row.template_id,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), expiresAt: iso(row.expires_at),
  };
}

/**
 * The owner's draft as the API returns it, including the claim id of an interrupted hatch (their own request) and
 * the template it started from.
 */
export const publicDraft = (draft: StoredDraft): HatchDraft => draft;

/**
 * Hatch drafts (FR-6): one server draft per hatch, shared by Hatch, chat-led
 * mode and other workstreams. Capped at 10 live drafts per owner, 30-day TTL.
 */
export class HatchDraftRepository {
  constructor(private readonly db: Kysely<unknown>, private readonly lockOwner: (trx: Transaction<unknown>, ownerId: string) => Promise<void>,
    private readonly now: () => Date = () => new Date()) {}

  /**
   * Idempotent on clientRequestId; the cap counts every source. Cap check and insert share the owner lock.
   * `templateId` is recorded once, here: no later save changes it.
   */
  async create(ownerId: string, input: { clientRequestId: string; source: HatchDraft["source"]; payload: HatchDraftPayload; templateId?: string | null }) {
    return this.db.transaction().execute(async (trx) => {
      await this.lockOwner(trx, ownerId);
      const existing = await sql<DraftRow>`SELECT ${COLUMNS} FROM rabbit_hatch_drafts WHERE owner_id = ${ownerId} AND client_request_id = ${input.clientRequestId}`.execute(trx);
      if (existing.rows[0]) return { draft: toDraft(existing.rows[0]), created: false };
      const at = this.now();
      const live = await sql<{ count: string | number }>`
        SELECT count(*) AS count FROM rabbit_hatch_drafts WHERE owner_id = ${ownerId} AND ${unfinished(at.toISOString())}`.execute(trx);
      if (Number(live.rows[0]?.count ?? 0) >= RABBIT_DRAFT_CAP) throw new RabbitError("capacity");
      const draftId = `hdr_${randomBytes(12).toString("hex")}`;
      const inserted = await sql<DraftRow>`
        INSERT INTO rabbit_hatch_drafts (owner_id, draft_id, client_request_id, step, source, payload, template_id, created_at, updated_at, expires_at)
        VALUES (${ownerId}, ${draftId}, ${input.clientRequestId}, 'purpose', ${input.source}, ${JSON.stringify(input.payload)}::jsonb, ${input.templateId ?? null},
          ${at.toISOString()}, ${at.toISOString()}, ${new Date(at.getTime() + RABBIT_DRAFT_TTL_MS).toISOString()})
        RETURNING ${COLUMNS}`.execute(trx);
      return { draft: toDraft(inserted.rows[0]!), created: true };
    });
  }

  async get(ownerId: string, draftId: string, executor: Kysely<unknown> | Transaction<unknown> = this.db) {
    const result = await sql<DraftRow>`SELECT ${COLUMNS} FROM rabbit_hatch_drafts WHERE owner_id = ${ownerId} AND draft_id = ${draftId} AND ${readable(this.now().toISOString())}`.execute(executor);
    return result.rows[0] ? toDraft(result.rows[0]) : null;
  }

  /**
   * Unfinished drafts, newest first; optionally only those from one template. The cap keeps these to ten. An owner
   * with more (created before an expired interrupted hatch counted) still gets every interrupted hatch: those are
   * chosen first, since the list is the only way back to the rabbit one reserved.
   */
  async listLive(ownerId: string, filter: { templateId?: string } = {}) {
    const result = await sql<DraftRow>`SELECT ${COLUMNS} FROM (
        SELECT ${COLUMNS} FROM rabbit_hatch_drafts
        WHERE owner_id = ${ownerId} AND ${unfinished(this.now().toISOString())}
          ${filter.templateId === undefined ? sql`` : sql`AND template_id = ${filter.templateId}`}
        ORDER BY (hatch_request_id IS NOT NULL) DESC, updated_at DESC, draft_id LIMIT ${RABBIT_DRAFT_CAP}
      ) AS chosen ORDER BY updated_at DESC, draft_id`.execute(this.db);
    return result.rows.map(toDraft);
  }

  /** Revision-checked; payload keys merge at the top level. A hatched draft is read-only. */
  async patch(ownerId: string, draftId: string, input: { baseRevision: number; step?: HatchStep; payload?: HatchDraftPayload }) {
    const at = this.now().toISOString();
    const result = await sql<DraftRow>`
      UPDATE rabbit_hatch_drafts SET
        step = COALESCE(${input.step ?? null}, step),
        payload = payload || ${JSON.stringify(input.payload ?? {})}::jsonb,
        revision = revision + 1, updated_at = ${at}
      WHERE owner_id = ${ownerId} AND draft_id = ${draftId} AND revision = ${input.baseRevision}
        AND hatched_rabbit_id IS NULL AND hatch_request_id IS NULL AND expires_at > ${at}
        AND octet_length((payload || ${JSON.stringify(input.payload ?? {})}::jsonb)::text) <= 32768
      RETURNING ${COLUMNS}`.execute(this.db);
    if (result.rows[0]) return toDraft(result.rows[0]);
    const current = await this.get(ownerId, draftId);
    if (!current) throw new RabbitError("not_found");
    throw new RabbitError(current.hatchedRabbitId ? "invalid_request" : "conflict");
  }

  /**
   * A claim older than any hatch call (2 minutes) is no longer treated as a hatch in progress. A hatch slower than
   * that is still safe: it re-reads its claim (`holdsClaim`) when it reserves its rabbit.
   */
  private staleClaim(): string {
    return new Date(this.now().getTime() - 2 * 60_000).toISOString();
  }

  /**
   * Whether the hatch that claimed this draft reserved a rabbit it has not finished. Its agent file may already exist
   * and count toward the owner's agent cap, hidden until activation commits, and this draft's claim is the only
   * request that can finish it. Called with the draft row locked.
   */
  private async holdsUnfinishedRabbit(trx: Transaction<unknown>, ownerId: string, draftId: string, hatchRequestId: string): Promise<boolean> {
    // The hatch operation, and the ordinary custom operation a pre-upgrade claim used.
    const operations = [managedCustomHatchRequestId(ownerId, draftId, hatchRequestId), managedCustomOperationRequestId(ownerId, hatchRequestId)];
    const result = await sql`SELECT 1 FROM bot_operations WHERE owner_id = ${ownerId}
      AND client_request_id IN (${sql.join(operations)}) AND status <> 'active' LIMIT 1`.execute(trx);
    return result.rows.length > 0;
  }

  /**
   * Deletes one unhatched draft unless a hatch still depends on it. The row is locked first, and a hatch reserves its
   * rabbit under the same row lock (`holdsClaim`): it either reserved already and keeps the draft, or waits, finds
   * the draft gone and reserves nothing. `baseRevision` is checked in the same locked read.
   */
  private async removeUnheld(ownerId: string, draftId: string, baseRevision?: number, expiredAt?: string): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const locked = await sql<{ hatch_request_id: string | null }>`SELECT hatch_request_id FROM rabbit_hatch_drafts
        WHERE owner_id = ${ownerId} AND draft_id = ${draftId} AND hatched_rabbit_id IS NULL
          AND (hatch_request_id IS NULL OR updated_at < ${this.staleClaim()})
          ${baseRevision === undefined ? sql`` : sql`AND revision = ${baseRevision}`}
          ${expiredAt === undefined ? sql`` : sql`AND expires_at <= ${expiredAt}`}
        FOR UPDATE`.execute(trx);
      const row = locked.rows[0];
      if (!row) return false;
      if (row.hatch_request_id !== null && await this.holdsUnfinishedRabbit(trx, ownerId, draftId, row.hatch_request_id)) return false;
      const removed = await sql`DELETE FROM rabbit_hatch_drafts WHERE owner_id = ${ownerId} AND draft_id = ${draftId} RETURNING draft_id`.execute(trx);
      return removed.rows.length > 0;
    });
  }

  /**
   * Revision-checked under the row lock, so a stale window never erases a newer save.
   * A draft being hatched (claimed) cannot be discarded until the hatch finishes, is released, or the claim is stale.
   * A stale claim that reserved a rabbit still holds the draft: discarding it would strand that rabbit's file, which
   * nothing else can finish and which keeps counting toward the owner's agent cap. Hatching again settles it.
   */
  async discard(ownerId: string, draftId: string, baseRevision: number): Promise<void> {
    if (await this.removeUnheld(ownerId, draftId, baseRevision)) return;
    throw new RabbitError(await this.get(ownerId, draftId) ? "conflict" : "not_found");
  }

  /** Releases a claim after the hatcher refused, so the owner can edit and hatch again. */
  async release(ownerId: string, draftId: string, hatchRequestId: string): Promise<void> {
    await sql`UPDATE rabbit_hatch_drafts SET hatch_request_id = NULL, hatch_settings_confirmed = NULL, updated_at = ${this.now().toISOString()}
      WHERE owner_id = ${ownerId} AND draft_id = ${draftId} AND hatch_request_id = ${hatchRequestId} AND hatched_rabbit_id IS NULL`.execute(this.db);
  }

  /**
   * Claims the draft for one hatch request before any bot is created, so two
   * different commits can never make two rabbits. Re-claiming with the same
   * request id succeeds (a retry after a crash).
   */
  /** Names held by other drafts that are being hatched right now (claimed, not yet hatched). */
  async claimedNames(executor: Kysely<unknown> | Transaction<unknown>, ownerId: string, exceptDraftId: string): Promise<string[]> {
    const result = await sql<{ name: string | null }>`SELECT payload->>'name' AS name FROM rabbit_hatch_drafts
      WHERE owner_id = ${ownerId} AND draft_id <> ${exceptDraftId} AND hatch_request_id IS NOT NULL AND hatched_rabbit_id IS NULL`.execute(executor);
    return result.rows.flatMap((row) => row.name ? [row.name] : []);
  }

  async claim(ownerId: string, draftId: string, baseRevision: number, hatchRequestId: string, name: string, confirmedSettings: boolean,
    executor: Kysely<unknown> | Transaction<unknown> = this.db):
    Promise<{ kind: "claimed"; name: string; confirmedSettings: boolean | null } | { kind: "replayed"; rabbitId: string }
      | { kind: "conflict" } | { kind: "taken" }> {
    // The first claim stores the chosen name and confirmation against the current revision.
    // A replay of this request keeps both, regardless of which principal resumed it.
    const result = await sql<{ name: string | null; hatch_settings_confirmed: boolean | null }>`
      UPDATE rabbit_hatch_drafts SET
        payload = CASE WHEN hatch_request_id IS NULL THEN payload || jsonb_build_object('name', ${name}::text) ELSE payload END,
        hatch_settings_confirmed = CASE WHEN hatch_request_id IS NULL THEN ${confirmedSettings} ELSE hatch_settings_confirmed END,
        hatch_request_id = ${hatchRequestId}, updated_at = ${this.now().toISOString()}
      WHERE owner_id = ${ownerId} AND draft_id = ${draftId} AND revision = ${baseRevision} AND hatched_rabbit_id IS NULL
        -- An expired draft takes no new claim, but the request already holding it can still finish its rabbit.
        AND ((hatch_request_id IS NULL AND expires_at > ${this.now().toISOString()}) OR hatch_request_id = ${hatchRequestId})
      RETURNING payload->>'name' AS name, hatch_settings_confirmed`.execute(executor);
    const row = result.rows[0];
    if (row?.name) return { kind: "claimed", name: row.name, confirmedSettings: row.hatch_settings_confirmed };
    const current = await this.get(ownerId, draftId, executor);
    if (!current) return { kind: "conflict" };
    if (current.hatchedRabbitId && current.hatchRequestId === hatchRequestId) return { kind: "replayed", rabbitId: current.hatchedRabbitId };
    return current.hatchRequestId && current.hatchRequestId !== hatchRequestId ? { kind: "taken" } : { kind: "conflict" };
  }

  /**
   * Whether this hatch request still holds the draft, read under the draft's row lock in the transaction that
   * reserves its rabbit. Cleanup takes the same lock before it looks for a reserved rabbit, so it either removed the
   * draft first (false here: nothing is reserved) or waits and then finds the reservation.
   */
  async holdsClaim(trx: Transaction<unknown>, ownerId: string, draftId: string, hatchRequestId: string): Promise<boolean> {
    const result = await sql`SELECT 1 FROM rabbit_hatch_drafts
      WHERE owner_id = ${ownerId} AND draft_id = ${draftId} AND hatch_request_id = ${hatchRequestId} FOR UPDATE`.execute(trx);
    return result.rows.length > 0;
  }

  /** Records the hatch once, revision-checked. Returns false when another commit won. */
  async markHatched(trx: Transaction<unknown>, ownerId: string, draftId: string, baseRevision: number, rabbitId: string, hatchRequestId: string): Promise<boolean> {
    const result = await sql`
      UPDATE rabbit_hatch_drafts SET hatched_rabbit_id = ${rabbitId}, hatch_request_id = ${hatchRequestId}, step = 'hatch',
        revision = revision + 1, updated_at = ${this.now().toISOString()}
      WHERE owner_id = ${ownerId} AND draft_id = ${draftId} AND revision = ${baseRevision}
        AND hatch_request_id = ${hatchRequestId} AND hatched_rabbit_id IS NULL
      RETURNING draft_id`.execute(trx);
    return result.rows.length === 1;
  }

  /**
   * TTL sweep: removes expired drafts only (hatched drafts are kept until they expire too). An expired draft whose
   * claim still holds an unfinished rabbit stays until that hatch settles; each claimed draft is decided on its own,
   * under its row lock, in bounded pages.
   */
  async sweep(): Promise<number> {
    const at = this.now().toISOString();
    const unclaimed = await sql`DELETE FROM rabbit_hatch_drafts WHERE expires_at <= ${at}
      AND (hatch_request_id IS NULL OR hatched_rabbit_id IS NOT NULL) RETURNING draft_id`.execute(this.db);
    let removed = unclaimed.rows.length;
    let after: { owner_id: string; draft_id: string } | undefined;
    for (let page = 0; page < SWEEP_CLAIMED_PAGES; page += 1) {
      const claimed: { rows: { owner_id: string; draft_id: string }[] } = await sql<{ owner_id: string; draft_id: string }>`
        SELECT owner_id, draft_id FROM rabbit_hatch_drafts
        WHERE expires_at <= ${at} AND hatch_request_id IS NOT NULL AND hatched_rabbit_id IS NULL
          ${after ? sql`AND (owner_id, draft_id) > (${after.owner_id}, ${after.draft_id})` : sql``}
        ORDER BY owner_id, draft_id LIMIT ${SWEEP_CLAIMED_PAGE}`.execute(this.db);
      for (const row of claimed.rows) {
        if (await this.removeUnheld(row.owner_id, row.draft_id, undefined, at)) removed += 1;
      }
      after = claimed.rows.at(-1);
      if (claimed.rows.length < SWEEP_CLAIMED_PAGE) break;
    }
    return removed;
  }
}
