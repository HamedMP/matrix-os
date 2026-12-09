import { randomBytes } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import {
  RABBIT_RELATIONSHIP_CAP, RabbitRelationshipSchema, wouldCreateCycle, type RabbitRelationship,
} from "@matrix-os/contracts/rabbits";
import { RabbitError } from "./errors.js";

interface Row { relationship_id: string; from_kind: string; from_ref: string; to_kind: string; to_ref: string; kind: string; created_at: Date | string }
const toRelationship = (row: Row): RabbitRelationship | null => {
  const parsed = RabbitRelationshipSchema.safeParse({ relationshipId: row.relationship_id, from: { kind: row.from_kind, ref: row.from_ref },
    to: { kind: row.to_kind, ref: row.to_ref }, kind: row.kind, createdAt: new Date(row.created_at).toISOString() });
  return parsed.success ? parsed.data : null;
};

/** R.8 relationships (FR-22). Cycle check and insert share the owner lock, so concurrent adds can't close a loop. */
export class RabbitRelationshipService {
  constructor(private readonly db: Kysely<unknown>, private readonly lockOwner: (trx: Transaction<unknown>, ownerId: string) => Promise<void>,
    private readonly now: () => Date = () => new Date()) {}

  private async rows(db: Kysely<unknown> | Transaction<unknown>, ownerId: string): Promise<RabbitRelationship[]> {
    const result = await sql<Row>`SELECT relationship_id, from_kind, from_ref, to_kind, to_ref, kind, created_at FROM rabbit_relationships
      WHERE owner_id = ${ownerId} ORDER BY created_at LIMIT ${RABBIT_RELATIONSHIP_CAP}`.execute(db);
    return result.rows.flatMap((row) => { const edge = toRelationship(row); return edge ? [edge] : []; });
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
