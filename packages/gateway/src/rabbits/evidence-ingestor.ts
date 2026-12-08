import { randomBytes } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { evidencePoints, skillLevel, type RabbitEvidenceKind } from "@matrix-os/contracts/rabbits";

export interface RabbitEvidence {
  ownerId: string;
  rabbitId: string;
  /** Skill areas this evidence counts toward (the template's skill map). */
  areas: readonly string[];
  kind: RabbitEvidenceKind;
  score?: number;
  /** Unique per source event; a replay records nothing. */
  dedupeKey: string;
  sourceRef?: Record<string, string>;
  caption?: string;
  observedAt: Date;
}

export const RABBIT_EVIDENCE_RETENTION_DAYS = 365;

/**
 * Records measured results (FR skill levels). Server-internal only: no route
 * accepts points. Evidence and the level rollup change in one transaction;
 * duplicates are ignored by unique key; pruning keeps the rollup.
 */
export class RabbitEvidenceIngestor {
  constructor(private readonly db: Kysely<unknown>) {}

  async record(evidence: RabbitEvidence): Promise<Array<{ area: string; level: number; leveledUp: boolean }>> {
    const points = evidencePoints(evidence.kind, evidence.score);
    return this.db.transaction().execute(async (trx) => {
      const changes: Array<{ area: string; level: number; leveledUp: boolean }> = [];
      for (const area of [...new Set(evidence.areas)].slice(0, 8)) {
        const inserted = await sql<{ evidence_id: string }>`
          INSERT INTO rabbit_skill_evidence (owner_id, evidence_id, rabbit_id, area, kind, points, source_ref, caption, dedupe_key, observed_at)
          VALUES (${evidence.ownerId}, ${`ev_${randomBytes(10).toString("hex")}`}, ${evidence.rabbitId}, ${area}, ${evidence.kind}, ${points},
            ${JSON.stringify(evidence.sourceRef ?? {})}::jsonb, ${evidence.caption ?? null}, ${evidence.dedupeKey}, ${evidence.observedAt.toISOString()})
          ON CONFLICT (owner_id, dedupe_key, area) DO NOTHING RETURNING evidence_id`.execute(trx);
        if (inserted.rows.length === 0) continue;
        const before = await sql<{ points: number }>`
          SELECT points FROM rabbit_skill_levels WHERE owner_id = ${evidence.ownerId} AND rabbit_id = ${evidence.rabbitId} AND area = ${area} FOR UPDATE`.execute(trx);
        const total = (before.rows[0]?.points ?? 0) + points;
        const previous = skillLevel(before.rows[0]?.points ?? 0).level;
        const level = skillLevel(total).level;
        await sql`
          INSERT INTO rabbit_skill_levels (owner_id, rabbit_id, area, points, level, last_caption, updated_at)
          VALUES (${evidence.ownerId}, ${evidence.rabbitId}, ${area}, ${total}, ${level}, ${evidence.caption ?? null}, ${evidence.observedAt.toISOString()})
          ON CONFLICT (owner_id, rabbit_id, area) DO UPDATE SET points = ${total}, level = ${level},
            last_caption = COALESCE(${evidence.caption ?? null}, rabbit_skill_levels.last_caption), updated_at = ${evidence.observedAt.toISOString()}`.execute(trx);
        changes.push({ area, level, leveledUp: level > previous });
      }
      return changes;
    });
  }

  /** Drops evidence older than a year; levels stay in the rollup. */
  async prune(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - RABBIT_EVIDENCE_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const result = await sql`DELETE FROM rabbit_skill_evidence WHERE observed_at < ${cutoff} RETURNING evidence_id`.execute(this.db);
    return result.rows.length;
  }
}
