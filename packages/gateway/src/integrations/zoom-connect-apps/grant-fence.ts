import { createHash } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { PlatformDatabase } from "../../platform-db.js";
import { workspaceAccountId } from "../google-workspace/types.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";

async function lockZoomSubject(tx: Transaction<PlatformDatabase>, subject: string) {
  const key = createHash("sha256").update(`matrix:zoom:deauthorization:${subject}`).digest("hex");
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(tx);
  return key;
}

export async function assertZoomConsentCurrent(tx: Transaction<PlatformDatabase>, subject: string, consentStartedAt: Date) {
  const key = await lockZoomSubject(tx, subject);
  const prior = await sql`SELECT 1 FROM matrix_zoom_deauthorization
    WHERE subject_hash=${key} AND expires_at > now() AND deauthorized_at >= ${consentStartedAt}`.execute(tx);
  if (prior.rows.length) throw new GoogleWorkspaceOAuthError("consent_required");
}

export async function revokeZoomConsent(db: Kysely<PlatformDatabase>, subject: string, deauthorizedAt: Date) {
  await db.transaction().execute(async tx => {
    const key = await lockZoomSubject(tx, subject);
    await sql`INSERT INTO matrix_zoom_deauthorization (subject_hash,deauthorized_at,expires_at)
      VALUES (${key},${deauthorizedAt},now() + interval '15 minutes')
      ON CONFLICT (subject_hash) DO UPDATE SET deauthorized_at=GREATEST(matrix_zoom_deauthorization.deauthorized_at, EXCLUDED.deauthorized_at),
        expires_at=EXCLUDED.expires_at`.execute(tx);
    const result = await sql<{ connection_id: string; user_id: string }>`DELETE FROM matrix_google_workspace_credentials w
      USING connected_services c WHERE w.service='zoom' AND w.subject=${subject} AND c.id=w.connection_id
        AND c.user_id=w.user_id AND c.service='zoom' AND c.pipedream_account_id=('matrix_zoom_' || c.id::text)
        AND COALESCE(w.authorization_started_at,c.connected_at) <= ${deauthorizedAt}
      RETURNING w.connection_id,w.user_id`.execute(tx);
    const row = result.rows[0];
    if (!row) return;
    const removed = await tx.deleteFrom("connected_services").where("id", "=", row.connection_id).where("user_id", "=", row.user_id)
      .where("service", "=", "zoom").where("pipedream_account_id", "=", workspaceAccountId(row.connection_id, "zoom"))
      .returning("id").executeTakeFirst();
    if (!removed) throw new Error("Integration cleanup unavailable");
  });
}
