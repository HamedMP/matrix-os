import { createHash, randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { kernelMemoryKind } from "@matrix-os/kernel";
import { memoryContentHash, type MemoryOwner } from "./repository.js";

/** At most this many legacy rows are imported; the SQLite file itself is never modified. */
export const LEGACY_IMPORT_LIMIT = 5_000;

export interface LegacyKernelMemory { id: string; content: string; category: string | null; createdAt: string | null }

/**
 * One-time copy of the kernel's SQLite memories into Postgres (spec 2783 C4 "Migrate"). Idempotent by legacy id,
 * serialised per owner by a transaction advisory lock, recorded in memory_settings.legacy_import_at, and retried on
 * the next boot after a failure. Imported rows are active (the owner told the kernel to remember them) and labelled
 * "Remembered before memory controls".
 */
export async function importLegacyKernelMemories(db: Kysely<unknown>, owner: MemoryOwner,
  readLegacy: () => readonly LegacyKernelMemory[]): Promise<{ imported: number; skipped: boolean }> {
  const lockKey = BigInt.asIntN(64, BigInt(`0x${createHash("sha256").update(`memory-legacy:${owner.type}:${owner.ownerId}`).digest("hex").slice(0, 16)}`));
  return db.transaction().execute(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(${lockKey.toString()}::bigint)`.execute(tx);
    const done = await sql<{ at: string | null }>`SELECT legacy_import_at::text AS at FROM memory_settings
      WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`.execute(tx);
    if (done.rows[0]?.at) return { imported: 0, skipped: true };
    let imported = 0;
    for (const row of readLegacy().slice(0, LEGACY_IMPORT_LIMIT)) {
      const content = row.content.trim();
      if (!content || new TextEncoder().encode(content).byteLength > 4096) continue;
      // A fact the owner forgot for good stays forgotten: never re-import a suppressed text.
      const suppressed = await sql`SELECT 1 FROM memory_suppressions WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId}
        AND content_hash = ${memoryContentHash(content)}`.execute(tx);
      if (suppressed.rows.length) continue;
      const created = row.createdAt && !Number.isNaN(Date.parse(row.createdAt)) ? new Date(row.createdAt).toISOString() : new Date().toISOString();
      const inserted = await sql<{ id: string }>`INSERT INTO memory_items
          (id, owner_type, owner_id, kind, content, content_hash, scope, source, state, legacy_id, created_at, updated_at)
        VALUES (${`umem_${randomUUID().replaceAll("-", "")}`}, ${owner.type}, ${owner.ownerId}, ${kernelMemoryKind(row.category ?? undefined)},
          ${content}, ${memoryContentHash(content)}, 'everywhere',
          ${JSON.stringify({ kind: "legacy_kernel", label: "Matrix" })}::jsonb, 'active', ${row.id.slice(0, 200)}, ${created}::timestamptz, ${created}::timestamptz)
        ON CONFLICT DO NOTHING RETURNING id`.execute(tx);
      imported += inserted.rows.length;
    }
    await sql`INSERT INTO memory_settings (owner_type, owner_id, paused, legacy_import_at, revision)
      VALUES (${owner.type}, ${owner.ownerId}, false, now(), 0)
      ON CONFLICT (owner_type, owner_id) DO UPDATE SET legacy_import_at = now()`.execute(tx);
    return { imported, skipped: false };
  });
}
