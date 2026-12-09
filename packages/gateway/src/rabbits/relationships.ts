import { randomBytes } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import {
  RABBIT_RELATIONSHIP_CAP, RabbitGraphRefSchema, RabbitRelationshipSchema, wouldCreateCycle, type RabbitGraphRef, type RabbitRelationship,
} from "@matrix-os/contracts/rabbits";
import { RabbitError } from "./errors.js";

interface Row { relationship_id: string; from_kind: string; from_ref: string; to_kind: string; to_ref: string; kind: string; created_at: Date | string }
const toRelationship = (row: Row): RabbitRelationship | null => {
  const parsed = RabbitRelationshipSchema.safeParse({ relationshipId: row.relationship_id, from: { kind: row.from_kind, ref: row.from_ref },
    to: { kind: row.to_kind, ref: row.to_ref }, kind: row.kind, createdAt: new Date(row.created_at).toISOString() });
  return parsed.success ? parsed.data : null;
};

async function relationshipRows(db: Kysely<unknown> | Transaction<unknown>, ownerId: string): Promise<RabbitRelationship[]> {
  const result = await sql<Row>`SELECT relationship_id, from_kind, from_ref, to_kind, to_ref, kind, created_at FROM rabbit_relationships
    WHERE owner_id = ${ownerId} ORDER BY created_at LIMIT ${RABBIT_RELATIONSHIP_CAP}`.execute(db);
  return result.rows.flatMap((row) => { const edge = toRelationship(row); return edge ? [edge] : []; });
}

/**
 * Who a rabbit reports to (Hatch "Reports to"): its reports_to link, the oldest when the graph holds several. A link
 * to a rabbit that is no longer live reads as none.
 */
export async function readReportsTo(db: Kysely<unknown> | Transaction<unknown>, ownerId: string, rabbitId: string): Promise<RabbitGraphRef | null> {
  const result = await sql<{ to_kind: string; to_ref: string }>`
    SELECT link.to_kind, link.to_ref FROM rabbit_relationships link
    WHERE link.owner_id = ${ownerId} AND link.kind = 'reports_to' AND link.from_kind = 'rabbit' AND link.from_ref = ${rabbitId}
      AND (link.to_kind = 'person' OR EXISTS (SELECT 1 FROM rabbit_profiles manager
        WHERE manager.owner_id = link.owner_id AND manager.rabbit_id = link.to_ref AND manager.archived_at IS NULL))
    ORDER BY link.created_at, link.relationship_id LIMIT 1`.execute(db);
  const parsed = RabbitGraphRefSchema.safeParse(result.rows[0] ? { kind: result.rows[0].to_kind, ref: result.rows[0].to_ref } : null);
  return parsed.success ? parsed.data : null;
}

/**
 * Makes `target` the one node a rabbit reports to: removes its reports_to links and adds the new one; null only
 * removes. Runs in the caller's transaction, which must hold the owner lock (as `add` does), so the loop check and the
 * insert cannot interleave with another link. Anything but `ok` wrote a removal the caller must roll back.
 */
export async function replaceReportsTo(trx: Transaction<unknown>, ownerId: string, rabbitId: string, target: RabbitGraphRef | null,
  at: string): Promise<"ok" | "cycle" | "capacity"> {
  await sql`DELETE FROM rabbit_relationships WHERE owner_id = ${ownerId} AND kind = 'reports_to'
    AND from_kind = 'rabbit' AND from_ref = ${rabbitId}`.execute(trx);
  if (target === null) return "ok";
  const edge = { from: { kind: "rabbit" as const, ref: rabbitId }, to: target, kind: "reports_to" as const };
  if (target.kind === "rabbit" && target.ref === rabbitId) return "cycle";
  const count = await sql<{ count: string | number }>`SELECT count(*) AS count FROM rabbit_relationships WHERE owner_id = ${ownerId}`.execute(trx);
  if (Number(count.rows[0]?.count ?? 0) >= RABBIT_RELATIONSHIP_CAP) return "capacity";
  if (wouldCreateCycle(await relationshipRows(trx, ownerId), edge)) return "cycle";
  await sql`
    INSERT INTO rabbit_relationships (owner_id, relationship_id, from_kind, from_ref, to_kind, to_ref, kind, created_at)
    VALUES (${ownerId}, ${`rel_${randomBytes(10).toString("hex")}`}, 'rabbit', ${rabbitId}, ${target.kind}, ${target.ref}, 'reports_to', ${at})`.execute(trx);
  return "ok";
}

/** R.8 relationships (FR-22). Cycle check and insert share the owner lock, so concurrent adds can't close a loop. */
export class RabbitRelationshipService {
  constructor(private readonly db: Kysely<unknown>, private readonly lockOwner: (trx: Transaction<unknown>, ownerId: string) => Promise<void>,
    private readonly now: () => Date = () => new Date()) {}

  private rows(db: Kysely<unknown> | Transaction<unknown>, ownerId: string): Promise<RabbitRelationship[]> {
    return relationshipRows(db, ownerId);
  }

  list(ownerId: string): Promise<RabbitRelationship[]> {
    return this.rows(this.db, ownerId);
  }

  async add(ownerId: string, edge: Pick<RabbitRelationship, "from" | "to" | "kind">): Promise<RabbitRelationship> {
    return this.db.transaction().execute(async (trx) => {
      await this.lockOwner(trx, ownerId);
      const existing = await this.rows(trx, ownerId);
      const duplicate = existing.find((entry) => entry.kind === edge.kind && entry.from.kind === edge.from.kind && entry.from.ref === edge.from.ref
        && entry.to.kind === edge.to.kind && entry.to.ref === edge.to.ref);
      if (duplicate) return duplicate;
      if (existing.length >= RABBIT_RELATIONSHIP_CAP) throw new RabbitError("capacity");
      if (wouldCreateCycle(existing, edge)) throw new RabbitError("conflict");
      const inserted = await sql<Row>`
        INSERT INTO rabbit_relationships (owner_id, relationship_id, from_kind, from_ref, to_kind, to_ref, kind, created_at)
        VALUES (${ownerId}, ${`rel_${randomBytes(10).toString("hex")}`}, ${edge.from.kind}, ${edge.from.ref}, ${edge.to.kind}, ${edge.to.ref}, ${edge.kind}, ${this.now().toISOString()})
        ON CONFLICT (owner_id, from_kind, from_ref, to_kind, to_ref, kind) DO NOTHING
        RETURNING relationship_id, from_kind, from_ref, to_kind, to_ref, kind, created_at`.execute(trx);
      if (inserted.rows[0]) return toRelationship(inserted.rows[0])!;
      // The same link already exists (a racing add): return it.
      const winner = (await this.rows(trx, ownerId)).find((entry) => entry.kind === edge.kind && entry.from.kind === edge.from.kind
        && entry.from.ref === edge.from.ref && entry.to.kind === edge.to.kind && entry.to.ref === edge.to.ref);
      if (!winner) throw new RabbitError("conflict");
      return winner;
    });
  }

  async remove(ownerId: string, relationshipId: string): Promise<void> {
    const result = await sql`DELETE FROM rabbit_relationships WHERE owner_id = ${ownerId} AND relationship_id = ${relationshipId} RETURNING relationship_id`.execute(this.db);
    if (result.rows.length === 0) throw new RabbitError("not_found");
  }

  /** Hand-off routing input (FR-22): who a rabbit hands completed work to. */
  async handOffTargets(ownerId: string, rabbitId: string): Promise<string[]> {
    const result = await sql<{ to_ref: string }>`SELECT to_ref FROM rabbit_relationships
      WHERE owner_id = ${ownerId} AND kind = 'hands_off_to' AND from_kind = 'rabbit' AND from_ref = ${rabbitId} AND to_kind = 'rabbit'`.execute(this.db);
    return result.rows.map((row) => row.to_ref);
  }
}
