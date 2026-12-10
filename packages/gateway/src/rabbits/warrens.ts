import { randomBytes } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import {
  WARREN_CAPS, WarrenCardSchema, WarrenMemberSchema,
  type Warren, type WarrenCard, type WarrenColumn, type WarrenMember, type WarrenSummary,
} from "@matrix-os/contracts/rabbits";
import { RabbitError } from "./errors.js";

/** How long finished cards stay before they are pruned. */
export const WARREN_DONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** How long a deleted warren stays before it is removed for good. */
export const WARREN_DELETED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const newId = (prefix: string) => `${prefix}_${randomBytes(10).toString("hex")}`;
const iso = (value: Date | string) => new Date(value).toISOString();

interface CardRow {
  card_id: string; title: string; col: WarrenColumn; rank: number | string; assignee_kind: "rabbit" | "person" | null; assignee_ref: string | null;
  revision: number | string; updated_at: Date | string; done_at: Date | string | null;
}

function toCard(row: CardRow): WarrenCard | null {
  const assignee = row.assignee_kind && row.assignee_ref ? WarrenMemberSchema.safeParse({ kind: row.assignee_kind, ref: row.assignee_ref }) : null;
  const parsed = WarrenCardSchema.safeParse({ cardId: row.card_id, title: row.title, column: row.col, rank: Number(row.rank),
    assignee: assignee?.success ? assignee.data : null, revision: Number(row.revision), updatedAt: iso(row.updated_at) });
  return parsed.success ? parsed.data : null;
}

/**
 * Warrens (FR-20): a team of rabbits and people with a board and shared memory.
 * Lock order: owner lock → warren row. Caps are checked under the warren row
 * lock, in the same transaction as the write.
 *
 * The warren revision is the revision of the whole board: every change to a member, card or note locks the warren
 * row and advances it in the same transaction. Deleting the warren checks that revision in its UPDATE, so a delete
 * based on an older board is refused.
 */
export class RabbitWarrenService {
  constructor(private readonly db: Kysely<unknown>, private readonly lockOwner: (trx: Transaction<unknown>, ownerId: string) => Promise<void>,
    private readonly now: () => Date = () => new Date()) {}

  private async lockWarren(trx: Transaction<unknown>, ownerId: string, warrenId: string): Promise<{ revision: number }> {
    const row = await sql<{ revision: number | string }>`
      SELECT revision FROM rabbit_warrens WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} AND deleted_at IS NULL FOR UPDATE`.execute(trx);
    if (!row.rows[0]) throw new RabbitError("not_found");
    return { revision: Number(row.rows[0].revision) };
  }

  private async bump(trx: Transaction<unknown>, ownerId: string, warrenId: string): Promise<void> {
    await sql`UPDATE rabbit_warrens SET revision = revision + 1, updated_at = ${this.now().toISOString()} WHERE owner_id = ${ownerId} AND warren_id = ${warrenId}`.execute(trx);
  }

  /**
   * Retention: a deleted warren is kept 30 days, then removed for good. Its members, cards
   * and memory go in the same statement through their ON DELETE CASCADE foreign keys.
   */
  private async purgeDeleted(executor: Kysely<unknown> | Transaction<unknown>, ownerId: string | null): Promise<number> {
    const cutoff = new Date(this.now().getTime() - WARREN_DELETED_RETENTION_MS).toISOString();
    const result = await sql`DELETE FROM rabbit_warrens WHERE deleted_at < ${cutoff}
      ${ownerId === null ? sql`` : sql`AND owner_id = ${ownerId}`} RETURNING warren_id`.execute(executor);
    return result.rows.length;
  }

  /** Retention sweep across owners, for those who never create a warren again. */
  async sweep(): Promise<number> {
    return this.purgeDeleted(this.db, null);
  }

  async list(ownerId: string): Promise<WarrenSummary[]> {
    const warrens = await sql<{ warren_id: string; name: string; revision: number | string }>`
      SELECT warren_id, name, revision FROM rabbit_warrens WHERE owner_id = ${ownerId} AND deleted_at IS NULL ORDER BY created_at LIMIT ${WARREN_CAPS.warrens}`.execute(this.db);
    // Members of live warrens only, so deleted warrens never grow this read; both caps bound it.
    const members = await sql<{ warren_id: string; kind: string; ref: string }>`
      SELECT m.warren_id, m.kind, m.ref FROM rabbit_warren_members m
      JOIN rabbit_warrens w ON w.owner_id = m.owner_id AND w.warren_id = m.warren_id AND w.deleted_at IS NULL
      WHERE m.owner_id = ${ownerId} ORDER BY m.added_at LIMIT ${WARREN_CAPS.warrens * WARREN_CAPS.members}`.execute(this.db);
    return warrens.rows.map((row) => ({
      warrenId: row.warren_id, name: row.name, revision: Number(row.revision),
      rabbitIds: members.rows.filter((member) => member.warren_id === row.warren_id && member.kind === "rabbit").map((member) => member.ref),
      people: members.rows.filter((member) => member.warren_id === row.warren_id && member.kind === "person").length,
    }));
  }

  async create(ownerId: string, input: { clientRequestId: string; name: string }): Promise<Warren> {
    const warrenId = await this.db.transaction().execute(async (trx) => {
      await this.lockOwner(trx, ownerId);
      // Every deleted warren was created first, so purging here bounds what an owner's deletes leave behind.
      await this.purgeDeleted(trx, ownerId);
      const existing = await sql<{ warren_id: string }>`SELECT warren_id FROM rabbit_warrens WHERE owner_id = ${ownerId} AND client_request_id = ${input.clientRequestId}`.execute(trx);
      if (existing.rows[0]) return existing.rows[0].warren_id;
      const count = await sql<{ count: string | number }>`SELECT count(*) AS count FROM rabbit_warrens WHERE owner_id = ${ownerId} AND deleted_at IS NULL`.execute(trx);
      if (Number(count.rows[0]?.count ?? 0) >= WARREN_CAPS.warrens) throw new RabbitError("capacity");
      const at = this.now().toISOString();
      // Idempotent on the unique request key, even without the owner lock: a racing create returns the same warren.
      const inserted = await sql<{ warren_id: string }>`INSERT INTO rabbit_warrens (owner_id, warren_id, client_request_id, name, created_at, updated_at)
        VALUES (${ownerId}, ${newId("wrn")}, ${input.clientRequestId}, ${input.name}, ${at}, ${at})
        ON CONFLICT (owner_id, client_request_id) DO NOTHING RETURNING warren_id`.execute(trx);
      if (inserted.rows[0]) return inserted.rows[0].warren_id;
      const winner = await sql<{ warren_id: string }>`SELECT warren_id FROM rabbit_warrens WHERE owner_id = ${ownerId} AND client_request_id = ${input.clientRequestId}`.execute(trx);
      if (!winner.rows[0]) throw new RabbitError("conflict");
      return winner.rows[0].warren_id;
    });
    return this.get(ownerId, warrenId);
  }

  async get(ownerId: string, warrenId: string): Promise<Warren> {
    const summary = (await this.list(ownerId)).find((entry) => entry.warrenId === warrenId);
    if (!summary) throw new RabbitError("not_found");
    const members = await sql<{ kind: string; ref: string }>`
      SELECT kind, ref FROM rabbit_warren_members WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} ORDER BY added_at`.execute(this.db);
    const dayStart = new Date(this.now());
    dayStart.setUTCHours(0, 0, 0, 0);
    // Open cards are capped on insert, so all of them fit; today's done cards get their own cap.
    const open = await sql<CardRow>`
      SELECT card_id, title, col, rank, assignee_kind, assignee_ref, revision, updated_at, done_at FROM rabbit_warren_cards
      WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} AND col <> 'done_today'
      ORDER BY col, rank, card_id LIMIT ${WARREN_CAPS.openCards}`.execute(this.db);
    const done = await sql<CardRow>`
      SELECT card_id, title, col, rank, assignee_kind, assignee_ref, revision, updated_at, done_at FROM rabbit_warren_cards
      WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} AND col = 'done_today' AND done_at >= ${dayStart.toISOString()}
      ORDER BY done_at DESC, card_id LIMIT ${WARREN_CAPS.doneTodayShown}`.execute(this.db);
    const cards = { rows: [...open.rows, ...done.rows] };
    const memory = await sql<{ item_id: string; text: string; created_at: Date | string }>`
      SELECT item_id, text, created_at FROM rabbit_warren_memory WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} ORDER BY created_at DESC LIMIT ${WARREN_CAPS.memory}`.execute(this.db);
    return {
      ...summary,
      members: members.rows.flatMap((row) => { const parsed = WarrenMemberSchema.safeParse(row); return parsed.success ? [parsed.data] : []; }),
      cards: cards.rows.flatMap((row) => { const card = toCard(row); return card ? [card] : []; }),
      memory: memory.rows.map((row) => ({ itemId: row.item_id, text: row.text, createdAt: iso(row.created_at) })),
    };
  }

  /**
   * Revision-checked in the UPDATE itself: a stale board never deletes a warren changed since. A change in flight
   * holds the warren row lock, so this statement waits for it and then sees the advanced revision.
   */
  async remove(ownerId: string, warrenId: string, baseRevision: number): Promise<void> {
    const live = sql`owner_id = ${ownerId} AND warren_id = ${warrenId} AND deleted_at IS NULL`;
    const result = await sql`UPDATE rabbit_warrens SET deleted_at = ${this.now().toISOString()}
      WHERE ${live} AND revision = ${baseRevision} RETURNING warren_id`.execute(this.db);
    if (result.rows.length > 0) return;
    const exists = await sql`SELECT 1 FROM rabbit_warrens WHERE ${live}`.execute(this.db);
    throw new RabbitError(exists.rows.length ? "conflict" : "not_found");
  }

  async addMember(ownerId: string, warrenId: string, baseRevision: number, member: WarrenMember, isLiveRabbit: (rabbitId: string) => boolean): Promise<Warren> {
    if (member.kind === "rabbit" && !isLiveRabbit(member.ref)) throw new RabbitError("not_found");
    await this.db.transaction().execute(async (trx) => {
      const { revision } = await this.lockWarren(trx, ownerId, warrenId);
      if (revision !== baseRevision) throw new RabbitError("conflict");
      const count = await sql<{ count: string | number }>`SELECT count(*) AS count FROM rabbit_warren_members WHERE owner_id = ${ownerId} AND warren_id = ${warrenId}`.execute(trx);
      if (Number(count.rows[0]?.count ?? 0) >= WARREN_CAPS.members) throw new RabbitError("capacity");
      await sql`INSERT INTO rabbit_warren_members (owner_id, warren_id, kind, ref, added_at) VALUES (${ownerId}, ${warrenId}, ${member.kind}, ${member.ref}, ${this.now().toISOString()})
        ON CONFLICT DO NOTHING`.execute(trx);
      await this.bump(trx, ownerId, warrenId);
    });
    return this.get(ownerId, warrenId);
  }

  async removeMember(ownerId: string, warrenId: string, baseRevision: number, member: WarrenMember): Promise<Warren> {
    await this.db.transaction().execute(async (trx) => {
      const { revision } = await this.lockWarren(trx, ownerId, warrenId);
      if (revision !== baseRevision) throw new RabbitError("conflict");
      await sql`DELETE FROM rabbit_warren_members WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} AND kind = ${member.kind} AND ref = ${member.ref}`.execute(trx);
      await this.bump(trx, ownerId, warrenId);
    });
    return this.get(ownerId, warrenId);
  }

  async addCard(ownerId: string, warrenId: string, input: { title: string; column: WarrenColumn; assignee?: WarrenMember | null }): Promise<WarrenCard> {
    return this.db.transaction().execute(async (trx) => {
      await this.lockWarren(trx, ownerId, warrenId);
      // Done cards are kept 30 days; older ones go before the total cap is checked, so history never blocks new work.
      const cutoff = new Date(this.now().getTime() - WARREN_DONE_RETENTION_MS).toISOString();
      await sql`DELETE FROM rabbit_warren_cards WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} AND col = 'done_today' AND done_at < ${cutoff}`.execute(trx);
      const open = await sql<{ count: string | number; total: string | number; top: number | null }>`
        SELECT count(*) FILTER (WHERE col <> 'done_today') AS count, count(*) AS total, max(rank) FILTER (WHERE col = ${input.column}) AS top
        FROM rabbit_warren_cards WHERE owner_id = ${ownerId} AND warren_id = ${warrenId}`.execute(trx);
      if (input.column !== "done_today" && Number(open.rows[0]?.count ?? 0) >= WARREN_CAPS.openCards) throw new RabbitError("capacity");
      if (Number(open.rows[0]?.total ?? 0) >= WARREN_CAPS.totalCards) throw new RabbitError("capacity");
      const at = this.now().toISOString();
      const row = await sql<CardRow>`
        INSERT INTO rabbit_warren_cards (owner_id, warren_id, card_id, title, col, rank, assignee_kind, assignee_ref, created_at, updated_at, done_at)
        VALUES (${ownerId}, ${warrenId}, ${newId("wcd")}, ${input.title}, ${input.column}, ${Number(open.rows[0]?.top ?? 0) + 1},
          ${input.assignee?.kind ?? null}, ${input.assignee?.ref ?? null}, ${at}, ${at}, ${input.column === "done_today" ? at : null})
        RETURNING card_id, title, col, rank, assignee_kind, assignee_ref, revision, updated_at, done_at`.execute(trx);
      await this.bump(trx, ownerId, warrenId);
      return toCard(row.rows[0]!)!;
    });
  }

  /**
   * Moves or renames a card, revision-checked on the card in the UPDATE itself: no lost update between two movers.
   * The warren revision advances in the same transaction, so a whole-warren delete based on the older board is refused.
   */
  async patchCard(ownerId: string, warrenId: string, cardId: string, input: { baseRevision: number; column?: WarrenColumn; rank?: number; title?: string }): Promise<WarrenCard> {
    return this.db.transaction().execute(async (trx) => {
      // A deleted warren's cards are gone to the owner: not found, whatever the revision.
      await this.lockWarren(trx, ownerId, warrenId);
      if (input.column && input.column !== "done_today") {
        // Reopening a done card counts against the open-card cap, under the same warren lock as inserts.
        const current = await sql<{ col: string }>`SELECT col FROM rabbit_warren_cards WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} AND card_id = ${cardId}`.execute(trx);
        if (current.rows[0]?.col === "done_today") {
          const count = await sql<{ count: string | number }>`SELECT count(*) AS count FROM rabbit_warren_cards WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} AND col <> 'done_today'`.execute(trx);
          if (Number(count.rows[0]?.count ?? 0) >= WARREN_CAPS.openCards) throw new RabbitError("capacity");
        }
      }
      const at = this.now().toISOString();
      const card = sql`owner_id = ${ownerId} AND warren_id = ${warrenId} AND card_id = ${cardId}`;
      const result = await sql<CardRow>`
        UPDATE rabbit_warren_cards SET
          col = COALESCE(${input.column ?? null}, col),
          rank = COALESCE(${input.rank ?? null}::double precision, rank),
          title = COALESCE(${input.title ?? null}, title),
          done_at = CASE WHEN COALESCE(${input.column ?? null}, col) = 'done_today' THEN COALESCE(done_at, ${at}::timestamptz) ELSE NULL END,
          revision = revision + 1, updated_at = ${at}
        WHERE ${card} AND revision = ${input.baseRevision}
        RETURNING card_id, title, col, rank, assignee_kind, assignee_ref, revision, updated_at, done_at`.execute(trx);
      if (!result.rows[0]) {
        // Throwing rolls the transaction back: a refused change leaves the warren revision alone.
        const exists = await sql`SELECT 1 FROM rabbit_warren_cards WHERE ${card}`.execute(trx);
        throw new RabbitError(exists.rows.length ? "conflict" : "not_found");
      }
      await this.bump(trx, ownerId, warrenId);
      return toCard(result.rows[0])!;
    });
  }

  /**
   * Revision-checked in the DELETE itself, like a move: a stale board never erases a card changed since.
   * The warren revision advances in the same transaction.
   */
  async removeCard(ownerId: string, warrenId: string, cardId: string, baseRevision: number): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      // A deleted warren's cards are gone to the owner: not found, whatever the revision.
      await this.lockWarren(trx, ownerId, warrenId);
      const card = sql`owner_id = ${ownerId} AND warren_id = ${warrenId} AND card_id = ${cardId}`;
      const result = await sql`DELETE FROM rabbit_warren_cards WHERE ${card} AND revision = ${baseRevision} RETURNING card_id`.execute(trx);
      if (result.rows.length === 0) {
        const exists = await sql`SELECT 1 FROM rabbit_warren_cards WHERE ${card}`.execute(trx);
        throw new RabbitError(exists.rows.length ? "conflict" : "not_found");
      }
      await this.bump(trx, ownerId, warrenId);
    });
  }

  async addMemory(ownerId: string, warrenId: string, text: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.lockWarren(trx, ownerId, warrenId);
      const count = await sql<{ count: string | number }>`SELECT count(*) AS count FROM rabbit_warren_memory WHERE owner_id = ${ownerId} AND warren_id = ${warrenId}`.execute(trx);
      if (Number(count.rows[0]?.count ?? 0) >= WARREN_CAPS.memory) throw new RabbitError("capacity");
      await sql`INSERT INTO rabbit_warren_memory (owner_id, warren_id, item_id, text, created_at) VALUES (${ownerId}, ${warrenId}, ${newId("wmm")}, ${text}, ${this.now().toISOString()})`.execute(trx);
      await this.bump(trx, ownerId, warrenId);
    });
  }

  /** Removes a note and advances the warren revision in one transaction; a deleted warren's notes are not found. */
  async removeMemory(ownerId: string, warrenId: string, itemId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.lockWarren(trx, ownerId, warrenId);
      const result = await sql`DELETE FROM rabbit_warren_memory WHERE owner_id = ${ownerId} AND warren_id = ${warrenId} AND item_id = ${itemId} RETURNING item_id`.execute(trx);
      if (result.rows.length === 0) throw new RabbitError("not_found");
      await this.bump(trx, ownerId, warrenId);
    });
  }
}
