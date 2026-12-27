import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { PlatformDatabase } from "../../platform-db.js";
import { workspaceAccountId } from "../google-workspace/types.js";

const maxPending = 8;
type ExchangeGrant = { id: string; encrypted: string; blocked: boolean };

// Only an explicit disconnect or fresh consent may release an overdue fence.
// Retain the last known encrypted pair for cleanup and the old deadline as a
// marker that revoking it cannot prove revocation of a lost replacement.
async function releaseOverdueRotations(tx: Kysely<PlatformDatabase>, owner: string, disconnectId?: string) {
  const target = disconnectId !== undefined ? sql`AND connection_id=${disconnectId}` : sql``;
  await sql`WITH released AS (
    UPDATE matrix_google_workspace_credentials
    SET revision=gen_random_uuid(), linear_rotation_pending=FALSE, refresh_lease_until=NULL, revoking=${disconnectId !== undefined}
    WHERE user_id=${owner} AND service='linear' ${target} AND linear_rotation_pending
      AND linear_rotation_until <= clock_timestamp()
      AND (refresh_lease_until IS NULL OR refresh_lease_until <= clock_timestamp())
      AND (revoke_lease_until IS NULL OR revoke_lease_until <= clock_timestamp())
    RETURNING connection_id
  ) UPDATE connected_services c SET status='expired' FROM released r
    WHERE c.id=r.connection_id AND c.user_id=${owner} AND c.service='linear' AND c.status='active'
      AND c.pipedream_account_id=${workspaceAccountId("", "linear")} || c.id::text`.execute(tx);
}

// Linear identifies the workspace only after token exchange. Reserve space for
// any possible replacement while the caller holds the short owner row lock.
export async function reserveLinearExchange(tx: Transaction<PlatformDatabase>, owner: string,
  sameClient: (id: string, encrypted: string) => boolean) {
  const revision = randomUUID();
  const claimed = await sql`INSERT INTO matrix_linear_exchange_leases (user_id, revision, expires_at)
    VALUES (${owner}, ${revision}, clock_timestamp() + interval '30 seconds')
    ON CONFLICT (user_id) DO UPDATE SET revision=EXCLUDED.revision, expires_at=EXCLUDED.expires_at
    WHERE matrix_linear_exchange_leases.expires_at <= clock_timestamp() AND matrix_linear_exchange_leases.issued IS NULL
    RETURNING user_id`.execute(tx);
  if (!claimed.rows.length) throw new Error("Integration exchange pending");
  await releaseOverdueRotations(tx, owner);

  let cursor: string | undefined;
  for (;;) {
    const after = cursor ? sql`AND connection_id > ${cursor}` : sql``;
    const { rows } = await sql<ExchangeGrant>`SELECT connection_id AS id, encrypted,
      (revoking OR linear_rotation_pending OR COALESCE(refresh_lease_until > clock_timestamp(), FALSE)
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
      WHERE user_id=${owner} AND (expires_at > clock_timestamp() OR issued IS NOT NULL)`.execute(tx);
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

// Explicit disconnects must also fence the owner inventory when cleanup fails
// before beginRevoke. Ordinary reconnect cleanup leaves the active grant alone.
async function expireFencedLinearGrant(tx: Kysely<PlatformDatabase>, owner: string, id: string) {
  await tx.updateTable("connected_services").set({ status: "expired" })
    .where("id", "=", id).where("user_id", "=", owner).where("service", "=", "linear")
    .where("pipedream_account_id", "=", workspaceAccountId(id, "linear")).where("status", "=", "active").execute();
}

interface LinearGrants { encrypted: string; pending: string[] }

export function linearRetirement(db: Kysely<PlatformDatabase>) {
  return async (owner: string, id: string, revoke: (current: string, previous: string) => Promise<boolean>,
    disconnect: boolean) => {
    // Use the rotating-token lease to fence refresh, reconnect and parallel
    // disconnects. The revoking flag stays set on an interrupted disconnect.
    const revision = randomUUID();
    const grants = await claimOutsideLinearExchange(db, owner, async tx => {
      const { rows: [claimed] } = await sql<LinearGrants>`UPDATE matrix_google_workspace_credentials w
        SET revision=${revision}, refresh_lease_until=clock_timestamp() + interval '30 seconds', revoking=${disconnect}
        WHERE connection_id=${id} AND user_id=${owner} AND service='linear' AND (NOT revoking OR ${disconnect})
          AND NOT linear_rotation_pending AND cardinality(linear_pending_revocations) > 0
          AND (refresh_lease_until IS NULL OR refresh_lease_until <= clock_timestamp())
          AND (revoke_lease_until IS NULL OR revoke_lease_until <= clock_timestamp())
          AND EXISTS (SELECT 1 FROM connected_services c WHERE c.id=w.connection_id AND c.user_id=w.user_id
            AND c.service=w.service AND c.pipedream_account_id=${workspaceAccountId(id, "linear")})
        RETURNING encrypted, linear_pending_revocations AS pending`.execute(tx);
      if (disconnect && claimed) await expireFencedLinearGrant(tx, owner, id);
      return claimed;
    });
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

// An exchange can issue a usable token before scope validation, identity lookup
// or connection commit. Keep one sealed, non-dispatchable candidate per owner.
// A failed cleanup must never turn into a fresh exchange just because time passed.
export type LinearGrantRefs = readonly [access: string, refresh: string];
type Issuance = { revision: string; issued: string };
type CompareIssued = (issued: string, id: string, active: string) =>
  "same" | "distinct" | { defer: string };

async function classifyIssued(tx: Transaction<PlatformDatabase>, owner: string, issued: string, compare: CompareIssued) {
  let overlap: { id: string; encrypted: string } | undefined;
  let cursor: string | undefined;
  for (;;) {
    const after = cursor ? sql`AND connection_id > ${cursor}` : sql``;
    const { rows } = await sql<{ id: string; encrypted: string }>`SELECT connection_id AS id, encrypted
      FROM matrix_google_workspace_credentials WHERE user_id=${owner} AND service='linear' ${after}
      ORDER BY connection_id LIMIT 16`.execute(tx);
    for (const row of rows) {
      const match = compare(issued, row.id, row.encrypted);
      if (match === "same") return "same";
      if (match !== "distinct") overlap = { id: row.id, encrypted: match.defer };
    }
    if (rows.length < 16) return overlap ?? "distinct";
    cursor = rows[rows.length - 1]!.id;
  }
}

export async function indexLinearGrant(tx: Transaction<PlatformDatabase>, owner: string, id: string, refs?: LinearGrantRefs) {
  if (!refs) throw new Error("Missing integration references");
  const updated = await sql`UPDATE matrix_google_workspace_credentials SET linear_refs=ARRAY[${refs[0]},${refs[1]},revision::text]::text[]
    WHERE user_id=${owner} AND service='linear' AND connection_id=${id} RETURNING connection_id`.execute(tx);
  if (!updated.rows.length) throw new Error("Missing integration grant");
}

export function linearIssuance(db: Kysely<PlatformDatabase>) {
  return {
    async indexEarlierLinearGrants(refs: (owner: string, id: string, encrypted: string) => LinearGrantRefs) {
      // A rollback may rotate an encrypted grant without updating its references.
      // Reconcile after draining old writers. A lease-only change is safe to reindex.
      let cursor: string | undefined;
      for (;;) {
        const next: string | undefined = await db.transaction().execute(async tx => {
          const after = cursor ? sql`AND connection_id > ${cursor}` : sql``;
          const { rows } = await sql<{ owner: string; id: string; encrypted: string }>`
            SELECT user_id AS owner, connection_id AS id, encrypted FROM matrix_google_workspace_credentials
            WHERE service='linear' AND linear_refs[3] IS DISTINCT FROM revision::text ${after}
            ORDER BY connection_id LIMIT 32 FOR UPDATE`.execute(tx);
          for (const row of rows) {
            let markers: LinearGrantRefs;
            try {
              markers = refs(row.owner, row.id, row.encrypted);
            } catch (error: unknown) {
              // Quarantine the comparison, never drop a grant or fail unrelated provider startup.
              console.warn("[linear] Grant comparison unavailable", error instanceof Error ? error.name : "UnknownError");
              await sql`UPDATE matrix_google_workspace_credentials SET linear_refs=NULL
                WHERE service='linear' AND user_id=${row.owner} AND connection_id=${row.id}`.execute(tx);
              continue;
            }
            await indexLinearGrant(tx, row.owner, row.id, markers);
          }
          return rows.length === 32 ? rows[31]!.id : undefined;
        });
        if (!next) return;
        cursor = next;
      }
    },
    async claimLinearRecovery(owner: string, target?: { id: string; disconnect: boolean }) {
      const revision = randomUUID();
      return claimOutsideLinearExchange(db, owner, async tx => {
        // A consent callback does not know the workspace yet. Bound recovery
        // to one idle rotation and let exchange admission recheck every row.
        const disconnect = target?.disconnect ?? false;
        if (target?.disconnect) await releaseOverdueRotations(tx, owner, target.id);
        const id = target?.id ?? (await sql<{ id: string }>`SELECT connection_id AS id
          FROM matrix_google_workspace_credentials WHERE user_id=${owner} AND service='linear'
            AND linear_rotation_pending AND NOT revoking AND linear_rotation_until > clock_timestamp()
            AND (refresh_lease_until IS NULL OR refresh_lease_until <= clock_timestamp())
          ORDER BY linear_rotation_until, connection_id LIMIT 1`.execute(tx)).rows[0]?.id;
        if (!id) return null;
        const { rows: [row] } = await sql<{ encrypted: string }>`UPDATE matrix_google_workspace_credentials w
          SET revision=${revision}, refresh_lease_until=clock_timestamp() + interval '30 seconds', revoking=${disconnect}
          WHERE user_id=${owner} AND connection_id=${id} AND service='linear' AND linear_rotation_pending
            AND (NOT revoking OR ${disconnect}) AND linear_rotation_until > clock_timestamp()
            AND (refresh_lease_until IS NULL OR refresh_lease_until <= clock_timestamp())
            AND EXISTS (SELECT 1 FROM connected_services c WHERE c.id=w.connection_id AND c.user_id=w.user_id
              AND c.service=w.service AND c.status IN ('active','expired')
              AND c.pipedream_account_id=${workspaceAccountId(id, "linear")})
          RETURNING encrypted`.execute(tx);
        if (!row) return null;
        await expireFencedLinearGrant(tx, owner, id);
        return { id, encrypted: row.encrypted, revision };
      });
    },
    async pauseLinearRotation(owner: string, id: string, revision: string) {
      // Finish the network attempt, retaining the original recovery window.
      await db.transaction().execute(async tx => {
        const result = await sql`UPDATE matrix_google_workspace_credentials SET refresh_lease_until=NULL
          WHERE user_id=${owner} AND connection_id=${id} AND service='linear' AND revision=${revision}
            AND linear_rotation_pending RETURNING connection_id`.execute(tx);
        if (result.rows.length) await expireFencedLinearGrant(tx, owner, id);
      });
    },
    async canRetryLinearRotation(owner: string, id: string, revision: string) {
      const result = await sql`SELECT 1 FROM matrix_google_workspace_credentials
        WHERE user_id=${owner} AND connection_id=${id} AND service='linear' AND revision=${revision}
          AND linear_rotation_pending AND linear_rotation_until > clock_timestamp() + interval '10 seconds'
          AND refresh_lease_until > clock_timestamp() + interval '10 seconds'`.execute(db);
      return result.rows.length === 1;
    },
    async recordLinearRotation(owner: string, id: string, revision: string, encrypted: string, refs: LinearGrantRefs,
      disconnect = false) {
      // A new pair replaces the old one even if final validation or promotion fails.
      // Retain only revoke authority until the same lease promotes a validated pair.
      const save = () => db.transaction().execute(async tx => {
        const result = await sql`UPDATE matrix_google_workspace_credentials
          SET encrypted=${encrypted}, linear_rotation_pending=FALSE, linear_rotation_until=NULL
          WHERE connection_id=${id} AND user_id=${owner} AND service='linear' AND revision=${revision}
            AND revoking=${disconnect} AND refresh_lease_until IS NOT NULL AND (linear_rotation_pending OR encrypted=${encrypted})
          RETURNING connection_id`.execute(tx);
        if (!result.rows.length) throw new Error("Integration rotation unavailable");
        const connection = await tx.updateTable("connected_services").set({ status: "expired", scopes: [] })
          .where("user_id", "=", owner).where("service", "=", "linear").where("id", "=", id)
          .where("status", "in", ["active", "expired"]).where("pipedream_account_id", "=", workspaceAccountId(id, "linear"))
          .returning("id").executeTakeFirst();
        if (!connection) throw new Error("Integration rotation unavailable");
        await indexLinearGrant(tx, owner, id, refs);
      });
      try {
        await save();
      } catch (error: unknown) {
        // One retry of the same ciphertext and revision, never a second provider request.
        console.warn("[linear] Retrying rotation receipt", error instanceof Error ? error.name : "UnknownError");
        await save();
      }
    },
    async recordLinearIssue(owner: string, revision: string, issued: string) {
      const claim = await sql`UPDATE matrix_linear_exchange_leases SET issued=${issued}
        WHERE user_id=${owner} AND revision=${revision} AND issued IS NULL RETURNING revision`.execute(db);
      if (!claim.rows.length) throw new Error("Integration exchange unavailable");
    },
    async recoverLinearIssue(owner: string, failed: Issuance | undefined, compare: CompareIssued,
      revoke: (issued: string) => Promise<void>, refs: (issued: string) => LinearGrantRefs, disconnectId?: string) {
      const job = await db.transaction().execute(async tx => {
        const user = await tx.selectFrom("users").select("id").where("id", "=", owner).forUpdate().executeTakeFirst();
        if (!user) return;
        // Only the originating callback can stop a live exchange. Other callers
        // can recover an abandoned one after expiry, including after a restart.
        const filter = failed ? sql`revision=${failed.revision}` : sql`issued IS NOT NULL AND expires_at <= clock_timestamp()`;
        const { rows: [lease] } = await sql<{revision: string; issued: string | null}>`
          SELECT revision, issued FROM matrix_linear_exchange_leases WHERE user_id=${owner} AND ${filter} FOR UPDATE`.execute(tx);
        const issued = lease?.issued ?? failed?.issued;
        if (!lease || !issued) return;
        if (disconnectId) {
          // A failed provider cleanup cannot reopen an explicitly disconnected
          // connection. Leave unrelated workspaces callable throughout.
          const fenced = await sql`UPDATE matrix_google_workspace_credentials w SET revoking=TRUE, revision=${randomUUID()}
            WHERE user_id=${owner} AND service='linear' AND connection_id=${disconnectId} AND NOT linear_rotation_pending
              AND EXISTS (SELECT 1 FROM connected_services c WHERE c.id=w.connection_id AND c.user_id=w.user_id
                AND c.service=w.service AND c.pipedream_account_id=${workspaceAccountId(disconnectId, "linear")})
            RETURNING connection_id`.execute(tx);
          if (!fenced.rows.length) return;
          await expireFencedLinearGrant(tx, owner, disconnectId);
        }
        const [access, refresh] = refs(issued);
        const overlaps = await sql<{ reused: boolean }>`
          SELECT linear_refs[2]=${refresh} AS reused FROM matrix_google_workspace_credentials
          WHERE user_id<>${owner} AND service='linear' AND linear_refs && ARRAY[${access},${refresh}]::text[]
          ORDER BY reused DESC LIMIT 1`.execute(tx);
        const overlap = overlaps.rows.at(0);
        // A shared access token or an unreadable earlier row makes revocation
        // unsafe. Keep the sealed candidate until a rotation or repair resolves it.
        const unknown = !overlap && await sql`SELECT 1 FROM matrix_google_workspace_credentials
          WHERE service='linear' AND user_id<>${owner} AND linear_refs IS NULL LIMIT 1`.execute(tx);
        if ((overlap && !overlap.reused) || (unknown && unknown.rows.length)) {
          await sql`UPDATE matrix_linear_exchange_leases SET issued=${issued}, expires_at=clock_timestamp()
            WHERE user_id=${owner} AND revision=${lease.revision}`.execute(tx);
          return { blocked: true } as const;
        }
        const match = overlap ? "same" : await classifyIssued(tx, owner, issued, compare);
        if (match === "distinct") {
          // Rotate the lease before network I/O. A late callback cannot commit or cancel this claim.
          const claim = randomUUID();
          await sql`UPDATE matrix_linear_exchange_leases SET revision=${claim}, issued=${issued},
            expires_at=clock_timestamp() + interval '30 seconds'
            WHERE user_id=${owner} AND revision=${lease.revision}`.execute(tx);
          return { claim, issued };
        }
        if (match !== "same") {
          const appended = await sql`UPDATE matrix_google_workspace_credentials
            SET linear_pending_revocations=array_append(linear_pending_revocations, ${match.encrypted})
            WHERE user_id=${owner} AND service='linear' AND connection_id=${match.id}
              AND cardinality(linear_pending_revocations) < ${maxPending} RETURNING connection_id`.execute(tx);
          if (!appended.rows.length) throw new Error("Integration cleanup pending");
        }
        await sql`DELETE FROM matrix_linear_exchange_leases WHERE user_id=${owner} AND revision=${lease.revision}`.execute(tx);
      });
      if (!job) return;
      if (job.blocked) throw new Error("Integration cleanup pending");
      try {
        await revoke(job.issued);
        await sql`DELETE FROM matrix_linear_exchange_leases WHERE user_id=${owner} AND revision=${job.claim}`.execute(db);
      } catch (error: unknown) {
        await sql`UPDATE matrix_linear_exchange_leases SET expires_at=clock_timestamp()
          WHERE user_id=${owner} AND revision=${job.claim}`.execute(db);
        throw error;
      }
    },
  };
}
