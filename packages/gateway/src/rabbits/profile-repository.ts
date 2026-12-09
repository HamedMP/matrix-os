import { sql, type Kysely } from "kysely";
import type { RabbitLook, RabbitSliders } from "@matrix-os/contracts/rabbits";

export interface RabbitDetailRow {
  pronouns: string | null;
  purpose: string | null;
  aspirations: string[];
  trait_chips: string[];
  sliders: RabbitSliders | null;
  autonomy: "ask_all" | "ask_risky" | "act_report" | "full";
  action_overrides: Record<string, { rule: "allow" | "ask" | "deny"; thresholdMicroUsd?: number }>;
}

export interface RabbitProfileFields {
  pronouns?: string | null;
  career?: string;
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

/** Profile and memory SQL. Every write is revision-checked in the statement itself. */
export class RabbitProfileRepository {
  constructor(private readonly db: Kysely<unknown>) {}

  async detail(ownerId: string, rabbitId: string): Promise<RabbitDetailRow | null> {
    const result = await sql<RabbitDetailRow>`
      SELECT pronouns, purpose, aspirations, trait_chips, sliders, autonomy, action_overrides FROM rabbit_profiles
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND archived_at IS NULL`.execute(this.db);
    return result.rows[0] ?? null;
  }

  /** One UPDATE … WHERE revision = :base; no read-then-write. */
  async patch(ownerId: string, rabbitId: string, baseRevision: number, fields: RabbitProfileFields, at: string): Promise<WriteOutcome<{ revision: number }>> {
    const sets = [
      fields.pronouns !== undefined ? sql`pronouns = ${fields.pronouns}` : null,
      fields.career !== undefined ? sql`career = ${fields.career}` : null,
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
      UPDATE rabbit_profiles SET ${sql.join(sets)}, revision = revision + 1, updated_at = ${at}
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND archived_at IS NULL AND revision = ${baseRevision}
      RETURNING revision`.execute(this.db);
    if (result.rows[0]) return { kind: "ok", row: { revision: Number(result.rows[0].revision) } };
    return (await this.exists(ownerId, rabbitId)) ? { kind: "conflict" } : { kind: "not_found" };
  }

  async exists(ownerId: string, rabbitId: string): Promise<boolean> {
    const result = await sql`SELECT 1 FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND archived_at IS NULL`.execute(this.db);
    return result.rows.length > 0;
  }

  async revision(ownerId: string, rabbitId: string): Promise<number | null> {
    const result = await sql<{ revision: string | number }>`
      SELECT revision FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND archived_at IS NULL`.execute(this.db);
    return result.rows[0] ? Number(result.rows[0].revision) : null;
  }

  /** Bumps the revision only if it is still `baseRevision` (the retire claim). */
  async consumeRevision(ownerId: string, rabbitId: string, baseRevision: number, now: string): Promise<"ok" | "conflict" | "not_found"> {
    const result = await sql<{ revision: string | number }>`
      UPDATE rabbit_profiles SET revision = revision + 1, updated_at = ${now}
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND archived_at IS NULL AND revision = ${baseRevision}
      RETURNING revision`.execute(this.db);
    if (result.rows.length > 0) return "ok";
    return await this.revision(ownerId, rabbitId) === null ? "not_found" : "conflict";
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
