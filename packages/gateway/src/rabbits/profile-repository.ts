import { sql, type Kysely, type Transaction } from "kysely";
import type { RabbitGraphRef, RabbitLook, RabbitSliders, RabbitWorkHours, RabbitWorkIdentity } from "@matrix-os/contracts/rabbits";
import { readReportsTo } from "./relationships.js";

export interface RabbitDetailRow {
  work_hours: unknown;
  pronouns: string | null;
  purpose: string | null;
  aspirations: string[];
  trait_chips: string[];
  sliders: RabbitSliders | null;
  autonomy: "ask_all" | "ask_risky" | "act_report" | "full";
  action_overrides: Record<string, { rule: "allow" | "ask" | "deny"; thresholdMicroUsd?: number }>;
}

export const RABBIT_DETAIL_COLUMNS = sql`pronouns, purpose, aspirations, trait_chips, sliders, autonomy, action_overrides, work_hours`;

export interface RabbitProfileFields {
  pronouns?: string | null;
  career?: string;
  role?: string | null;
  workIdentity?: RabbitWorkIdentity | null;
  workHours?: RabbitWorkHours | null;
  purpose?: string | null;
  aspirations?: string[];
  traitChips?: string[];
  sliders?: RabbitSliders;
  look?: RabbitLook;
  pausedUntil?: string | null;
  autonomy?: "ask_all" | "ask_risky" | "act_report" | "full";
  actionOverrides?: Record<string, { rule: "allow" | "ask" | "deny"; thresholdMicroUsd?: number }>;
}

export interface RabbitMemoryRow {
  item_id: string;
  kind: "preference" | "fact" | "episode";
  content: string;
  source: Record<string, unknown>;
  confirmed: boolean;
  pinned_at: Date | string | null;
  revision: number | string;
  updated_at: Date | string;
}

export type WriteOutcome<T> = { kind: "ok"; row: T } | { kind: "conflict" } | { kind: "not_found" };

/** What the profile row records about the character block in the agent's instructions. */
export interface RabbitInstructionSync {
  /** sha256 of each block the system wrote or was about to write; null until a character edit decides what it wrote before. */
  blockHashes: string[] | null;
  /** Revision of the newest character edit the agent's instructions do not hold yet; null when in step. */
  pendingRevision: number | null;
  /** A hatch compiled this rabbit's first block and saved its character. */
  hatched: boolean;
}

/** A character edit: saved with its pending mark, and with the block hashes to start the record from when it has none. */
export interface RabbitCharacterEdit {
  blockHashes: string[] | null;
}

const MAX_BLOCK_HASHES = 8;

/**
 * Profile and memory SQL. Every owner edit is revision-checked in the statement itself. The instruction sync record
 * (block hashes, pending mark) is bookkeeping: it never bumps the revision the owner's edits are checked against.
 */
export class RabbitProfileRepository {
  constructor(private readonly db: Kysely<unknown>) {}

  /** For an edit that writes more than the profile row (the reports-to link): pass the transaction to `patch`. */
  transaction<T>(work: (trx: Transaction<unknown>) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(work);
  }

  async detail(ownerId: string, rabbitId: string): Promise<RabbitDetailRow | null> {
    const result = await sql<RabbitDetailRow>`
      SELECT ${RABBIT_DETAIL_COLUMNS} FROM rabbit_profiles
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND scope = 'personal' AND archived_at IS NULL`.execute(this.db);
    return result.rows[0] ?? null;
  }

  /** Who the rabbit reports to: see `readReportsTo`. */
  reportsTo(ownerId: string, rabbitId: string): Promise<RabbitGraphRef | null> {
    return readReportsTo(this.db, ownerId, rabbitId);
  }

  /**
   * Whether this database knows the zone name. The routine scheduler evaluates working hours in SQL, where an unknown
   * zone is an error, so a zone is stored only after the database itself has accepted it.
   */
  async knowsTimeZone(zone: string): Promise<boolean> {
    try {
      await sql`SELECT now() AT TIME ZONE ${zone}`.execute(this.db);
      return true;
    } catch (error: unknown) {
      // invalid_parameter_value: "time zone … not recognized".
      if (typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "22023") return false;
      throw error;
    }
  }

  /**
   * One UPDATE … WHERE revision = :base; no read-then-write. A character edit marks the instructions pending in the
   * same statement, so a crash or a failed agent write after it always leaves the gap on record.
   */
  async patch(ownerId: string, rabbitId: string, baseRevision: number, fields: RabbitProfileFields, at: string,
    character?: RabbitCharacterEdit, db: Kysely<unknown> | Transaction<unknown> = this.db): Promise<WriteOutcome<{ revision: number }>> {
    const sets = [
      sql`revision = revision + 1`,
      sql`updated_at = ${at}`,
      fields.workHours !== undefined ? sql`work_hours = ${fields.workHours === null ? null : JSON.stringify(fields.workHours)}::jsonb` : null,
      character ? sql`instructions_pending_revision = revision + 1` : null,
      character?.blockHashes ? sql`character_block_hashes = COALESCE(character_block_hashes, ${character.blockHashes}::text[])` : null,
      fields.pronouns !== undefined ? sql`pronouns = ${fields.pronouns}` : null,
      fields.career !== undefined ? sql`career = ${fields.career}` : null,
      fields.role !== undefined ? sql`role = ${fields.role}` : null,
      fields.workIdentity !== undefined
        ? sql`work_identity = ${fields.workIdentity === null ? null : JSON.stringify(fields.workIdentity)}::jsonb`
        : null,
      fields.purpose !== undefined ? sql`purpose = ${fields.purpose}` : null,
      fields.aspirations !== undefined ? sql`aspirations = ${JSON.stringify(fields.aspirations)}::jsonb` : null,
      fields.traitChips !== undefined ? sql`trait_chips = ${fields.traitChips}::text[]` : null,
      fields.sliders !== undefined ? sql`sliders = ${JSON.stringify(fields.sliders)}::jsonb` : null,
      fields.look !== undefined ? sql`look = ${JSON.stringify(fields.look)}::jsonb` : null,
      fields.pausedUntil !== undefined ? sql`paused_until = ${fields.pausedUntil}` : null,
      fields.autonomy !== undefined ? sql`autonomy = ${fields.autonomy}` : null,
      fields.actionOverrides !== undefined ? sql`action_overrides = ${JSON.stringify(fields.actionOverrides)}::jsonb` : null,
    ].filter((value) => value !== null);
    const result = await sql<{ revision: number | string }>`
      UPDATE rabbit_profiles SET ${sql.join(sets)}
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND scope = 'personal' AND archived_at IS NULL AND revision = ${baseRevision}
      RETURNING revision`.execute(db);
    if (result.rows[0]) return { kind: "ok", row: { revision: Number(result.rows[0].revision) } };
    return (await this.exists(ownerId, rabbitId, db)) ? { kind: "conflict" } : { kind: "not_found" };
  }

  async exists(ownerId: string, rabbitId: string, db: Kysely<unknown> | Transaction<unknown> = this.db): Promise<boolean> {
    const result = await sql`SELECT 1 FROM rabbit_profiles
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND scope = 'personal' AND archived_at IS NULL`.execute(db);
    return result.rows.length > 0;
  }

  async revision(ownerId: string, rabbitId: string): Promise<number | null> {
    const result = await sql<{ revision: string | number }>`
      SELECT revision FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId}
        AND scope = 'personal' AND archived_at IS NULL`.execute(this.db);
    return result.rows[0] ? Number(result.rows[0].revision) : null;
  }

  /** Bumps the revision only if it is still `baseRevision` (the retire claim). */
  async consumeRevision(ownerId: string, rabbitId: string, baseRevision: number, now: string): Promise<"ok" | "conflict" | "not_found"> {
    const result = await sql<{ revision: string | number }>`
      UPDATE rabbit_profiles SET revision = revision + 1, updated_at = ${now}
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND scope = 'personal' AND archived_at IS NULL AND revision = ${baseRevision}
      RETURNING revision`.execute(this.db);
    if (result.rows.length > 0) return "ok";
    return await this.revision(ownerId, rabbitId) === null ? "not_found" : "conflict";
  }

  async isOrganizationRabbit(ownerId: string, rabbitId: string): Promise<boolean> {
    const result = await sql`SELECT 1 FROM rabbit_profiles
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND scope = 'org'`.execute(this.db);
    return result.rows.length > 0;
  }

  async instructionSync(ownerId: string, rabbitId: string): Promise<RabbitInstructionSync | null> {
    const result = await sql<{ hashes: string[] | null; pending: string | number | null; hatched: boolean }>`
      SELECT character_block_hashes AS hashes, instructions_pending_revision AS pending, template_ref IS NOT NULL AS hatched
      FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND archived_at IS NULL`.execute(this.db);
    const row = result.rows[0];
    return row ? { blockHashes: row.hashes, pendingRevision: row.pending === null ? null : Number(row.pending), hatched: row.hatched } : null;
  }

  /**
   * Records block hashes before the agent write that needs them, newest last. Added in the statement, so two syncs
   * never drop each other's; the oldest go past the cap, never the ones given here.
   */
  async recordBlockHashes(ownerId: string, rabbitId: string, hashes: readonly string[]): Promise<void> {
    await sql`
      UPDATE rabbit_profiles SET character_block_hashes = (
        SELECT array_agg(entry ORDER BY ord) FROM (
          SELECT entry, max(ord) AS ord
          FROM unnest(COALESCE(character_block_hashes, '{}'::text[]) || ${[...hashes]}::text[]) WITH ORDINALITY AS known(entry, ord)
          GROUP BY entry ORDER BY max(ord) DESC LIMIT ${MAX_BLOCK_HASHES}
        ) AS newest)
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId}`.execute(this.db);
  }

  /**
   * After the agent holds the character compiled from `revision`: forgets the block that was replaced, and clears the
   * pending mark unless a newer character edit is waiting. Answers whether a sync is still pending.
   */
  async settleInstructions(ownerId: string, rabbitId: string, input: { replaced: string | null; revision: number }): Promise<boolean> {
    const result = await sql<{ pending: string | number | null }>`
      UPDATE rabbit_profiles SET
        ${input.replaced === null ? sql`` : sql`character_block_hashes = array_remove(character_block_hashes, ${input.replaced}),`}
        instructions_pending_revision = CASE WHEN instructions_pending_revision <= ${input.revision} THEN NULL ELSE instructions_pending_revision END
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId}
      RETURNING instructions_pending_revision AS pending`.execute(this.db);
    return (result.rows[0]?.pending ?? null) !== null;
  }

  /** Live rabbits whose instructions are behind their saved character, oldest edit first; one owner, or all at startup. */
  async pendingInstructionSyncs(ownerId: string | null, limit: number): Promise<Array<{ ownerId: string; rabbitId: string }>> {
    const result = await sql<{ owner_id: string; rabbit_id: string }>`
      SELECT owner_id, rabbit_id FROM rabbit_profiles
      WHERE instructions_pending_revision IS NOT NULL AND archived_at IS NULL AND NOT is_matrix_rabbit
        ${ownerId === null ? sql`` : sql`AND owner_id = ${ownerId}`}
      ORDER BY updated_at, owner_id, rabbit_id LIMIT ${limit}`.execute(this.db);
    return result.rows.map((row) => ({ ownerId: row.owner_id, rabbitId: row.rabbit_id }));
  }

  async memories(ownerId: string, rabbitId: string, now: string): Promise<RabbitMemoryRow[]> {
    const result = await sql<RabbitMemoryRow>`
      SELECT item_id, kind, content, source, confirmed, pinned_at, revision, updated_at FROM bot_memory_items
      WHERE owner_id = ${ownerId} AND bot_id = ${rabbitId} AND forgotten_at IS NULL AND (expires_at IS NULL OR expires_at > ${now})
      ORDER BY pinned_at DESC NULLS LAST, updated_at DESC, item_id LIMIT 50`.execute(this.db);
    return result.rows;
  }

  async setPinned(ownerId: string, rabbitId: string, itemId: string, baseRevision: number, pinned: boolean, at: string): Promise<WriteOutcome<RabbitMemoryRow>> {
    const result = await sql<RabbitMemoryRow>`
      UPDATE bot_memory_items SET pinned_at = ${pinned ? at : null}, revision = revision + 1, updated_at = ${at}
      WHERE owner_id = ${ownerId} AND bot_id = ${rabbitId} AND item_id = ${itemId} AND forgotten_at IS NULL AND revision = ${baseRevision}
      RETURNING item_id, kind, content, source, confirmed, pinned_at, revision, updated_at`.execute(this.db);
    return this.memoryOutcome(result.rows[0], ownerId, rabbitId, itemId);
  }

  /** An owner edit is a confirmed memory. A forgotten item cannot be edited. */
  async editMemory(ownerId: string, rabbitId: string, itemId: string, baseRevision: number, content: string, at: string): Promise<WriteOutcome<RabbitMemoryRow>> {
    const result = await sql<RabbitMemoryRow>`
      UPDATE bot_memory_items SET content = ${content}, confirmed = true, revision = revision + 1, updated_at = ${at}
      WHERE owner_id = ${ownerId} AND bot_id = ${rabbitId} AND item_id = ${itemId} AND forgotten_at IS NULL AND revision = ${baseRevision}
      RETURNING item_id, kind, content, source, confirmed, pinned_at, revision, updated_at`.execute(this.db);
    return this.memoryOutcome(result.rows[0], ownerId, rabbitId, itemId);
  }

  private async memoryOutcome(row: RabbitMemoryRow | undefined, ownerId: string, rabbitId: string, itemId: string): Promise<WriteOutcome<RabbitMemoryRow>> {
    if (row) return { kind: "ok", row };
    const live = await sql`SELECT 1 FROM bot_memory_items WHERE owner_id = ${ownerId} AND bot_id = ${rabbitId} AND item_id = ${itemId} AND forgotten_at IS NULL`.execute(this.db);
    return live.rows.length > 0 ? { kind: "conflict" } : { kind: "not_found" };
  }
}
