import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { PlatformDatabase } from "../../platform-db.js";
import { workspaceAccountId } from "../google-workspace/types.js";

const maxPending = 8;
type ExchangeGrant = { id: string; encrypted: string; blocked: boolean };

// Linear identifies the workspace only after token exchange. Reserve space for
// any possible replacement while the caller holds the short owner row lock.
export async function reserveLinearExchange(tx: Transaction<PlatformDatabase>, owner: string,
  sameClient: (id: string, encrypted: string) => boolean) {
  const revision = randomUUID();
  const claimed = await sql`INSERT INTO matrix_linear_exchange_leases (user_id, revision, expires_at)
    VALUES (${owner}, ${revision}, clock_timestamp() + interval '30 seconds')
    ON CONFLICT (user_id) DO UPDATE SET revision=EXCLUDED.revision, expires_at=EXCLUDED.expires_at
    WHERE matrix_linear_exchange_leases.expires_at <= clock_timestamp() RETURNING user_id`.execute(tx);
  if (!claimed.rows.length) throw new Error("Integration exchange pending");

  let cursor: string | undefined;
  for (;;) {
    const after = cursor ? sql`AND connection_id > ${cursor}` : sql``;
    const { rows } = await sql<ExchangeGrant>`SELECT connection_id AS id, encrypted,
      (revoking OR COALESCE(refresh_lease_until > clock_timestamp(), FALSE)
        OR cardinality(linear_pending_revocations) >= ${maxPending}) AS blocked
      FROM matrix_google_workspace_credentials WHERE user_id=${owner} AND service='linear' ${after}
      ORDER BY connection_id LIMIT 16`.execute(tx);
    if (rows.some(row => row.blocked || !sameClient(row.id, row.encrypted))) {
      throw new Error("Integration cleanup required before reconnecting");
    }
    if (rows.length < 16) return revision;
    cursor = rows[rows.length - 1]!.id;
  }
}

// Serialize only the lease claims. No transaction spans a provider request.
// Reads of current grants remain available, including in other workspaces.
export function claimOutsideLinearExchange<T>(db: Kysely<PlatformDatabase>, owner: string,
  claim: (tx: Kysely<PlatformDatabase>) => Promise<T>) {
  return db.transaction().execute(async tx => {
    const user = await tx.selectFrom("users").select("id").where("id", "=", owner).forUpdate().executeTakeFirst();
    if (!user) return null;
    const live = await sql`SELECT 1 FROM matrix_linear_exchange_leases
      WHERE user_id=${owner} AND expires_at > clock_timestamp()`.execute(tx);
    return live.rows.length ? null : claim(tx);
  });
}

// Capture the credential before the locked row is overwritten. Limit the backlog if
// Linear is unavailable. A failed admission rolls back the whole connection update.
export async function stageLinearRetirement(tx: Transaction<PlatformDatabase>, owner: string, id: string) {
  const result = await sql`UPDATE matrix_google_workspace_credentials
    SET linear_pending_revocations=array_append(linear_pending_revocations, encrypted)
    WHERE connection_id=${id} AND user_id=${owner} AND service='linear'
      AND cardinality(linear_pending_revocations) < ${maxPending} RETURNING connection_id`.execute(tx);
  if (!result.rows.length) throw new Error("Integration cleanup pending");
}

interface LinearGrants { encrypted: string; pending: string[] }

export function linearRetirement(db: Kysely<PlatformDatabase>) {
  return async (owner: string, id: string, revoke: (current: string, previous: string) => Promise<boolean>,
    disconnect: boolean) => {
    // Use the rotating-token lease to fence refresh, reconnect and parallel
    // disconnects. The revoking flag stays set on an interrupted disconnect.
    const revision = randomUUID();
    const claim = await claimOutsideLinearExchange(db, owner, tx => sql<LinearGrants>`UPDATE matrix_google_workspace_credentials w
      SET revision=${revision}, refresh_lease_until=clock_timestamp() + interval '30 seconds', revoking=${disconnect}
      WHERE connection_id=${id} AND user_id=${owner} AND service='linear' AND (NOT revoking OR ${disconnect})
        AND cardinality(linear_pending_revocations) > 0
        AND (refresh_lease_until IS NULL OR refresh_lease_until <= clock_timestamp())
        AND (revoke_lease_until IS NULL OR revoke_lease_until <= clock_timestamp())
        AND EXISTS (SELECT 1 FROM connected_services c WHERE c.id=w.connection_id AND c.user_id=w.user_id
          AND c.service=w.service AND c.pipedream_account_id=${workspaceAccountId(id, "linear")})
      RETURNING encrypted, linear_pending_revocations AS pending`.execute(tx));
    const grants = claim?.rows[0];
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
