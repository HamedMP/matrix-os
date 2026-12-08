import { sql, type Kysely, type Selectable } from "kysely";
import type { BrainDatabase, BrainMoveRef } from "./database.js";
import { BrainError } from "./errors.js";

export type MoveIntent = Selectable<BrainDatabase["brain_file_move_intents"]>;
export const MAX_MOVE_REFS = 1024;
export const MAX_PENDING_MOVES = 500;
export const MAX_PENDING_REFS = 4096;

/** Path matches include descendants on a segment boundary. */
export function intersects(a: string, b: string): boolean {
  return a === "" || b === "" || a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}

export function remapPath(path: string, from: string, to: string) {
  return to + path.slice(from.length);
}

async function lockMoveOwner(db: Kysely<BrainDatabase>, ownerId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${"brain.fileMoves:" + ownerId}, 0))`.execute(db);
}

export async function lockMoveSources(db: Kysely<BrainDatabase>, ownerId: string) {
  await lockMoveOwner(db, ownerId);
  // Learned-note writers share-lock their source and acquire the artifact lease in the same transaction.
  await db.selectFrom("brain_sources").select("id").where("scope_kind", "=", "personal")
    .where("scope_id", "=", ownerId).orderBy("id").forUpdate().execute();
}

type BoundRef = Omit<BrainMoveRef, "identity"> & { busy: boolean };
export async function loadMoveRefs(db: Kysely<BrainDatabase>, ownerId: string, path: string, limit = MAX_MOVE_REFS + 1): Promise<BoundRef[]> {
  const under = (column: string) => {
    const ref = sql.ref(column);
    return path === "" ? sql`true` : sql`(${ref} = ${path} OR starts_with(${ref}, ${path + "/"}))`;
  };
  const query = await sql<BoundRef>`SELECT * FROM (
    SELECT 'artifact' AS kind, a.id, a.ref AS path, a.source_id,
      (COALESCE(a.write_until > clock_timestamp(), false) OR starts_with(s.status, 'forget')) AS busy
      FROM brain_source_artifacts a JOIN brain_sources s ON s.id = a.source_id
      WHERE s.scope_kind = 'personal' AND s.scope_id = ${ownerId} AND a.kind = 'note' AND ${under("a.ref")}
    UNION ALL SELECT 'capture', c.id, c.target_path, NULL::uuid, false FROM brain_captures c
      WHERE c.owner_id = ${ownerId} AND ${under("c.target_path")}
    UNION ALL SELECT 'entity', e.id, e.note_path, e.google_source_id, false FROM brain_entities e
      WHERE e.owner_id = ${ownerId} AND e.note_path IS NOT NULL AND ${under("e.note_path")}
  ) refs ORDER BY kind, id LIMIT ${limit}`.execute(db);
  return query.rows;
}

/** Holds move admission and settlement until the writer's transaction commits. */
export async function writableBrainMovePaths(db: Kysely<BrainDatabase>, ownerId: string, paths: readonly string[]): Promise<string[]> {
  await lockMoveOwner(db, ownerId);
  const result = await sql<{ path: string }>`SELECT p.path FROM jsonb_array_elements_text(${JSON.stringify(paths)}::jsonb) AS p(path)
    WHERE NOT EXISTS (SELECT 1 FROM brain_file_move_intents m WHERE m.owner_id = ${ownerId}
      AND (p.path = m.from_path OR p.path = m.to_path OR starts_with(p.path, m.from_path || '/') OR starts_with(p.path, m.to_path || '/')))`.execute(db);
  return result.rows.map(row => row.path);
}

/** Acquire before taking a source row lock or reserving a capture, inside the writer transaction. */
export async function assertBrainMoveWritable(db: Kysely<BrainDatabase>, ownerId: string, path: string): Promise<void> {
  if (!(await writableBrainMovePaths(db, ownerId, [path])).length) throw new BrainError("conflict");
}

/** The caller already proved the disk outcome. Update only the rows captured at admission. */
export async function applyMoveIntent(db: Kysely<BrainDatabase>, ownerId: string, id: string, published: boolean) {
  const row = await db.selectFrom("brain_file_move_intents").selectAll()
    .where("owner_id", "=", ownerId).where("id", "=", id).forUpdate().executeTakeFirst();
  if (!row) return;
  const bound = sql`jsonb_to_recordset(${JSON.stringify(row.refs)}::jsonb) AS r(kind text, id uuid, path text, source_id uuid)`;
  const moved = sql`${row.to_path}::text || substr(r.path, char_length(${row.from_path}::text) + 1)`;
  if (published) {
    const artifacts = await sql`UPDATE brain_source_artifacts a SET ref = ${moved} FROM ${bound}, brain_sources s
      WHERE r.kind = 'artifact' AND a.kind = 'note' AND a.id = r.id AND a.ref = r.path AND a.source_id = r.source_id
        AND s.id = a.source_id AND s.scope_kind = 'personal' AND s.scope_id = ${ownerId}
        AND (a.write_until IS NULL OR a.write_until <= clock_timestamp()) RETURNING a.id`.execute(db);
    const captures = await sql`UPDATE brain_captures c SET target_path = ${moved} FROM ${bound}
      WHERE r.kind = 'capture' AND c.id = r.id AND c.target_path = r.path AND c.owner_id = ${ownerId} RETURNING c.id`.execute(db);
    const entities = await sql`UPDATE brain_entities e SET note_path = ${moved} FROM ${bound}
      WHERE r.kind = 'entity' AND e.id = r.id AND e.note_path = r.path AND e.owner_id = ${ownerId} RETURNING e.id`.execute(db);
    if (artifacts.rows.length + captures.rows.length + entities.rows.length !== row.refs.length) throw new BrainError("conflict");
  }
  // An older watcher could index a temporarily published note before its registry moved.
  // Its destination copy can lack taint even if Files subsequently rolled the move back.
  await sql`DELETE FROM brain_items i USING ${bound}, brain_sources s
    WHERE r.kind = 'artifact' AND (i.path = ${moved} OR (${published} AND i.path = r.path))
      AND i.external_id = i.path AND i.kind = 'note' AND i.scope_id = ${ownerId} AND i.source_id = s.id
      AND s.kind = 'vault' AND s.scope_kind = 'personal' AND s.scope_id = ${ownerId}`.execute(db);
  await db.deleteFrom("brain_file_move_intents").where("owner_id", "=", ownerId).where("id", "=", id).execute();
}
