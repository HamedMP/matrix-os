import { MAX_APP_DATABASE_REQUEST_BYTES } from "@matrix-os/contracts";
import { sql, type Transaction } from "kysely";
import { z } from "zod/v4";
import { WhiteboardSceneSaveSchema, type WhiteboardSceneSave } from "../whiteboard-storage.js";
import type { OwnerCollaborationDatabase } from "./database.js";
import { sha256Hex } from "./direct-crypto.js";
import { CollaborationRepositoryError } from "./repository-shared.js";

const STAGE_DURATION_MS = 5 * 60_000;
const PART_BYTES = 48 * 1024;
const MAX_ACTIVE_STAGES = 32;
const StageId = z.uuid();
export const WhiteboardEditRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("save"), input: WhiteboardSceneSaveSchema }),
  z.strictObject({
    action: z.literal("begin"), stageId: StageId, size: z.number().int().min(1).max(MAX_APP_DATABASE_REQUEST_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  z.strictObject({
    action: z.literal("part"), stageId: StageId, offset: z.number().int().min(0).max(MAX_APP_DATABASE_REQUEST_BYTES - 1),
    data: z.string().min(4).max(PART_BYTES * 4 / 3).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  }),
  z.strictObject({ action: z.literal("finish"), stageId: StageId }),
]);

type StageInput = Exclude<z.output<typeof WhiteboardEditRequest>, { action: "save" }>;
type EditTransaction = Transaction<OwnerCollaborationDatabase>;
type StageRow = { stage_id: string; size: number; digest: string; body: Buffer; revision: string | null; expires_at: Date };

function conflict(): CollaborationRepositoryError {
  return new CollaborationRepositoryError("conflict", "Whiteboard edit is incomplete or changed");
}

export async function handleWhiteboardEditStage(
  db: EditTransaction,
  scopeId: string,
  actorId: string,
  request: StageInput,
  now: Date,
  apply: (input: WhiteboardSceneSave) => Promise<{ revision: string; changed: boolean }>,
): Promise<{ revision?: string; received?: number; changed: boolean }> {
  const { rows: [row] } = await sql<StageRow>`SELECT stage_id, size, digest, body, revision, expires_at
    FROM collaboration_whiteboard_edit_stages
    WHERE scope_id = ${scopeId}::uuid AND actor_id = ${actorId} FOR UPDATE`.execute(db);
  const current = row && new Date(row.expires_at).getTime() > now.getTime() ? row : undefined;
  if (request.action === "begin") {
    if (current?.stage_id === request.stageId) {
      if (current.digest !== request.sha256 || current.size !== request.size) throw conflict();
      return { received: current.revision ? current.size : current.body.byteLength, changed: false };
    }
    // A new revision from the same actor replaces their earlier staged edit.
    // An older sender still has to match the stage ID before appending or committing.
    // Share stage admission serializes across scopes in the same owner database.
    await sql`SELECT pg_advisory_xact_lock(hashtext('matrix:whiteboard:edit-stages'))`.execute(db);
    const { rows: [capacity] } = await sql<{ count: number }>`SELECT count(*)::int AS count
      FROM collaboration_whiteboard_edit_stages WHERE expires_at > ${now.toISOString()}`.execute(db);
    if ((capacity?.count ?? MAX_ACTIVE_STAGES) >= MAX_ACTIVE_STAGES && !current) {
      throw new CollaborationRepositoryError("capacity", "Too many staged Whiteboard edits");
    }
    await sql`INSERT INTO collaboration_whiteboard_edit_stages
      (scope_id, actor_id, stage_id, size, digest, expires_at)
      VALUES (${scopeId}::uuid, ${actorId}, ${request.stageId}::uuid, ${request.size}, ${request.sha256},
        ${new Date(now.getTime() + STAGE_DURATION_MS).toISOString()})
      ON CONFLICT (scope_id, actor_id) DO UPDATE SET stage_id = excluded.stage_id,
        size = excluded.size, digest = excluded.digest, expires_at = excluded.expires_at, revision = NULL, body = ''::bytea`.execute(db);
    return { received: 0, changed: false };
  }
  if (!current || current.stage_id !== request.stageId) throw conflict();
  if (current.revision) return { revision: current.revision, changed: false };
  if (request.action === "part") {
    const bytes = Buffer.from(request.data, "base64");
    const end = request.offset + bytes.byteLength;
    if (bytes.toString("base64") !== request.data || end > current.size || request.offset > current.body.byteLength) throw conflict();
    if (request.offset < current.body.byteLength) {
      if (!current.body.subarray(request.offset, end).equals(bytes)) throw conflict();
      return { received: current.body.byteLength, changed: false };
    }
    await sql`UPDATE collaboration_whiteboard_edit_stages SET body = body || ${bytes}
      WHERE scope_id = ${scopeId}::uuid AND actor_id = ${actorId}`.execute(db);
    return { received: end, changed: false };
  }
  if (current.body.byteLength !== current.size || sha256Hex(current.body) !== current.digest) throw conflict();
  const input = WhiteboardSceneSaveSchema.parse(JSON.parse(current.body.toString("utf8")));
  const completed = await apply(input);
  await sql`UPDATE collaboration_whiteboard_edit_stages SET revision = ${completed.revision}, body = ''::bytea
    WHERE scope_id = ${scopeId}::uuid AND actor_id = ${actorId}`.execute(db);
  return completed;
}
