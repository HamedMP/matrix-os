import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { PlatformDatabase } from "../../platform-db.js";
import { workspaceAccountId } from "../google-workspace/types.js";

// Capture the credential before the locked row is overwritten. Limit the backlog if
// Linear is unavailable. A failed admission rolls back the whole connection update.
export async function stageLinearRetirement(tx: Transaction<PlatformDatabase>, owner: string, id: string) {
  const result = await sql`UPDATE matrix_google_workspace_credentials
    SET linear_pending_revocations=array_append(linear_pending_revocations, encrypted)
    WHERE connection_id=${id} AND user_id=${owner} AND service='linear'
      AND cardinality(linear_pending_revocations) < 8 RETURNING connection_id`.execute(tx);
  if (!result.rows.length) throw new Error("Integration cleanup pending");
}

interface LinearGrants { encrypted: string; pending: string[] }

export function linearRetirement(db: Kysely<PlatformDatabase>) {
  return async (owner: string, id: string, revoke: (current: string, previous: string) => Promise<boolean>,
    disconnect: boolean) => {
    // Use the rotating-token lease to fence refresh, reconnect and parallel
    // disconnects. The revoking flag stays set on an interrupted disconnect.
    const revision = randomUUID();
    const claim = await sql<LinearGrants>`UPDATE matrix_google_workspace_credentials w
      SET revision=${revision}, refresh_lease_until=clock_timestamp() + interval '30 seconds', revoking=${disconnect}
      WHERE connection_id=${id} AND user_id=${owner} AND service='linear' AND (NOT revoking OR ${disconnect})
        AND cardinality(linear_pending_revocations) > 0
        AND (refresh_lease_until IS NULL OR refresh_lease_until <= clock_timestamp())
        AND (revoke_lease_until IS NULL OR revoke_lease_until <= clock_timestamp())
        AND EXISTS (SELECT 1 FROM connected_services c WHERE c.id=w.connection_id AND c.user_id=w.user_id
          AND c.service=w.service AND c.pipedream_account_id=${workspaceAccountId(id, "linear")})
      RETURNING encrypted, linear_pending_revocations AS pending`.execute(db);
    const grants = claim.rows[0];
    if (!grants) return;
    // No transaction or row lock spans a provider call. Acknowledge each
    // successful retirement so a later failure doesn't restart the batch.
    try {
      for (const previous of grants.pending) {
        if (!await revoke(grants.encrypted, previous)) continue;
        const ack = await sql`UPDATE matrix_google_workspace_credentials
          SET linear_pending_revocations=array_remove(linear_pending_revocations, ${previous})
          WHERE connection_id=${id} AND user_id=${owner} AND service='linear'
            AND revision=${revision} RETURNING connection_id`.execute(db);
        if (!ack.rows.length) throw new Error("Integration cleanup lease lost");
      }
    } finally {
      await sql`UPDATE matrix_google_workspace_credentials SET refresh_lease_until=NULL
        WHERE connection_id=${id} AND user_id=${owner} AND service='linear' AND revision=${revision}`.execute(db);
    }
  };
}
