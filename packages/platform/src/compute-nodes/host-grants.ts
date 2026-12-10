import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import type { ComputeNodeHostHeartbeat } from "@matrix-os/contracts/compute-nodes";
import type { PlatformDB } from "../db.js";
import type { PlatformMigrationExecutor } from "../database/migration-types.js";
import type { ApprovedNetworkBinding } from "./network-grants.js";

export const HOST_GRANTS_MIGRATION = { scope: "compute-node-hosts", revision: { generation: 1, fingerprint: "compute-node-host-grants-v1" } } as const;

export async function migrateHostGrants(db: PlatformMigrationExecutor) {
  await sql`CREATE TABLE IF NOT EXISTS compute_node_host_grants (
    node_id uuid NOT NULL REFERENCES compute_nodes(id) ON DELETE CASCADE,
    revision integer NOT NULL, host_epoch integer NOT NULL CHECK (host_epoch > 0),
    requested_at timestamptz NOT NULL DEFAULT now(), withdrawn_at timestamptz,
    runtime_slot text UNIQUE CHECK (runtime_slot ~ '^owned-[0-9a-f]{8}$'),
    connection_epoch bigint, state text, observed_at timestamptz,
    PRIMARY KEY (node_id, host_epoch)
  )`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS compute_node_host_current
    ON compute_node_host_grants(node_id) WHERE withdrawn_at IS NULL`.execute(db);
}

interface Grant {
  host_epoch: number;
  runtime_slot: string | null;
}

function granted(nodeId: string, grant: Grant & { runtime_slot: string }) {
  return { status: "granted" as const, machineId: nodeId, runtimeSlot: grant.runtime_slot, hostEpoch: grant.host_epoch };
}

/** The caller holds the signed pairing row lock and consumes the nonce through commit. */
export async function nodeHostGrant(db: PlatformDB, node: ApprovedNetworkBinding, request: boolean) {
  const row = (await sql<Grant>`SELECT host_epoch, runtime_slot FROM compute_node_host_grants
    WHERE node_id=${node.nodeId} AND revision=${node.revision} AND withdrawn_at IS NULL`.execute(db.executor)).rows[0];
  if (row?.runtime_slot) return granted(node.nodeId, { ...row, runtime_slot: row.runtime_slot });
  if (!request) return null;
  if (!row) {
    await sql`UPDATE compute_node_host_grants SET withdrawn_at=now()
      WHERE node_id=${node.nodeId} AND withdrawn_at IS NULL AND revision<>${node.revision}`.execute(db.executor);
    await sql`INSERT INTO compute_node_host_grants (node_id, revision, host_epoch)
      SELECT ${node.nodeId}, ${node.revision}, coalesce(max(host_epoch),0)+1 FROM compute_node_host_grants
      WHERE node_id=${node.nodeId}`.execute(db.executor);
  } else {
    await sql`UPDATE compute_node_host_grants SET requested_at=now()
      WHERE node_id=${node.nodeId} AND host_epoch=${row.host_epoch} AND requested_at < now() - interval '1 minute'`.execute(db.executor);
  }
  return { status: "pending" as const, approvalPath: "/connect?host=1&node=" + node.nodeId };
}

export async function ownerHostRequest(db: PlatformDB, owner: string, nodeId: string) {
  const { rows } = await sql<Grant & { name: string; paired_at: Date; revision: number; state: string | null; connection_epoch: string | number | null }>`
    SELECT n.display_name AS name, n.paired_at, n.revision, g.host_epoch, g.runtime_slot, g.connection_epoch,
      CASE WHEN g.observed_at > now() - interval '90 seconds' THEN g.state END AS state
    FROM compute_nodes n JOIN compute_node_host_grants g ON g.node_id=n.id AND g.revision=n.revision
    WHERE n.owner_id=${owner} AND n.id=${nodeId} AND n.revoked_at IS NULL AND g.withdrawn_at IS NULL
      AND (g.runtime_slot IS NOT NULL OR g.requested_at > now() - interval '15 minutes')`.execute(db.executor);
  const row = rows[0];
  return row && { name: row.name, pairedAt: row.paired_at.toISOString(), revision: row.revision, hostEpoch: row.host_epoch,
    status: row.runtime_slot ? "granted" : "pending", state: row.state, connectionEpoch: row.connection_epoch === null ? null : Number(row.connection_epoch) };
}

/** Owner admission holds the account-deletion lock; pairing and grant locks serialize against removal. */
export async function approveHostRequest(db: PlatformDB, owner: string, nodeId: string, revision: number, epoch: number) {
  const { rows } = await sql<Grant>`SELECT g.host_epoch, g.runtime_slot FROM compute_nodes n
    JOIN compute_node_host_grants g ON g.node_id=n.id AND g.revision=n.revision
    WHERE n.id=${nodeId} AND n.owner_id=${owner} AND n.revoked_at IS NULL AND n.revision=${revision}
      AND g.host_epoch=${epoch} AND g.withdrawn_at IS NULL
      AND (g.runtime_slot IS NOT NULL OR g.requested_at > now() - interval '15 minutes') FOR UPDATE OF n, g`.execute(db.executor);
  if (!rows.length) return null;
  if (rows[0].runtime_slot) return granted(nodeId, { host_epoch: epoch, runtime_slot: rows[0].runtime_slot });
  // A uniqueness violation aborts the transaction. A retried approval generates a new candidate.
  const slot = "owned-" + randomBytes(4).toString("hex");
  await sql`UPDATE compute_node_host_grants SET runtime_slot=${slot} WHERE node_id=${nodeId} AND host_epoch=${epoch}`.execute(db.executor);
  return granted(nodeId, { host_epoch: epoch, runtime_slot: slot });
}

export async function withdrawHostRequest(db: PlatformDB, owner: string, nodeId: string, revision: number, epoch: number, onlyIfPending: boolean) {
  const changed = await sql`UPDATE compute_node_host_grants g SET withdrawn_at=now()
    FROM compute_nodes n WHERE n.id=${nodeId} AND n.owner_id=${owner} AND n.revoked_at IS NULL
      AND n.revision=${revision} AND g.node_id=n.id AND g.revision=n.revision AND g.host_epoch=${epoch}
      AND g.withdrawn_at IS NULL AND (NOT ${onlyIfPending} OR g.runtime_slot IS NULL) RETURNING 1`.execute(db.executor);
  return changed.rows.length > 0;
}

export async function recordHostHeartbeat(db: PlatformDB, node: ApprovedNetworkBinding, report?: ComputeNodeHostHeartbeat) {
  if (!report) return;
  // A grant-only heartbeat can refresh an acknowledgement until the first gateway reports.
  const connectionEpoch = report.state === "granted" ? null : report.connectionEpoch;
  const changed = await sql`UPDATE compute_node_host_grants SET connection_epoch=${connectionEpoch},
    state=${report.state}, observed_at=clock_timestamp()
    WHERE node_id=${node.nodeId} AND revision=${node.revision} AND withdrawn_at IS NULL
      AND runtime_slot=${report.runtimeSlot} AND host_epoch=${report.hostEpoch}
      AND (connection_epoch IS NULL OR connection_epoch<=${connectionEpoch}) RETURNING 1`.execute(db.executor);
  if (changed.rows.length) return "ok";
  // A delayed observation from an older gateway cannot refresh readiness or withdraw the newer gateway.
  const current = await sql`SELECT 1 FROM compute_node_host_grants WHERE node_id=${node.nodeId}
    AND revision=${node.revision} AND runtime_slot=${report.runtimeSlot} AND host_epoch=${report.hostEpoch}
    AND withdrawn_at IS NULL`.execute(db.executor);
  return current.rows.length ? "stale" : "withdrawn";
}
