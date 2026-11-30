import { sql, type Kysely } from "kysely";
import type { OwnerCollaborationDatabase } from "./database.js";

const ARTIFACT_CLEANUP_BATCH_SIZE = 1_000;

export async function cleanupExpiredArtifacts(
  db: Kysely<OwnerCollaborationDatabase>,
  now: Date,
): Promise<void> {
  const cutoff = now.toISOString();
  await db.deleteFrom("collaboration_exports").where("id", "in", (query) => query
    .selectFrom("collaboration_exports").select("id")
    .where("expires_at", "<=", cutoff).orderBy("expires_at", "asc")
    .limit(ARTIFACT_CLEANUP_BATCH_SIZE)).execute();
  await sql`
    DELETE FROM collaboration_operations
    WHERE (scope_id, actor_id, client_request_id, operation_kind) IN (
      SELECT scope_id, actor_id, client_request_id, operation_kind
      FROM collaboration_operations
      WHERE expires_at <= ${cutoff}
        AND status IN ('completed', 'failed')
      ORDER BY expires_at ASC
      LIMIT ${ARTIFACT_CLEANUP_BATCH_SIZE}
    )
  `.execute(db);
  await sql`
    DELETE FROM collaboration_whiteboard_edit_stages
    WHERE expires_at <= ${cutoff} AND (scope_id, actor_id) IN (
      SELECT scope_id, actor_id FROM collaboration_whiteboard_edit_stages
      WHERE expires_at <= ${cutoff}
      ORDER BY expires_at ASC LIMIT ${ARTIFACT_CLEANUP_BATCH_SIZE}
    )
  `.execute(db);
}
