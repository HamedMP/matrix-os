import type { ComputeNodeCapacityReport, ComputeNodeHostReport, ComputeNodeReach } from "@matrix-os/contracts/compute-nodes";
import { sql } from "kysely";
import type { PlatformDB } from "../db.js";

interface NodeObservation {
  id: string;
  displayName: string;
  host: ComputeNodeHostReport;
  transport: "ssh" | "tailscale";
  revision: number;
  pairedAt: Date;
  lastSeenAt: Date | null;
  agentVersion: string;
  capacity: ComputeNodeCapacityReport | null;
  reach: ComputeNodeReach | null;
}

function observations(db: PlatformDB, owner: string, id?: string) {
  return sql<NodeObservation>`SELECT n.id, n.display_name AS "displayName", n.revision,
    n.paired_at AS "pairedAt", n.last_seen_at AS "lastSeenAt", n.capacity, n.reach,
    coalesce(n.agent_version, e.host_meta->>'agentVersion') AS "agentVersion", e.host_meta AS host, e.transport
    FROM compute_nodes n JOIN compute_node_enrollments e ON n.enrollment_id=e.id
    WHERE n.owner_id=${owner} AND n.revoked_at IS NULL ${id ? sql`AND n.id=${id}` : sql``}
    ORDER BY n.paired_at DESC, n.id LIMIT 256`.execute(db.executor);
}

export async function listOwnerComputeNodes(db: PlatformDB, owner: string) {
  const { rows } = await observations(db, owner);
  return { nodes: rows.map(({ reach: _reach, ...node }) => node) };
}

export async function readOwnerComputeReadiness(db: PlatformDB, owner: string, id: string) {
  const { rows: [node] } = await observations(db, owner, id);
  if (!node) return null;
  const live = node.lastSeenAt !== null && Date.now() - node.lastSeenAt.getTime() < 180_000;
  const reach = live && (node.transport === "tailscale" ? node.reach?.tailscale?.online
    : node.reach?.ssh?.listening && node.reach.ssh.hostKeys.length > 0);
  const capacity = live ? node.capacity : null;
  const power = capacity?.power;
  const unguardedLaptop = power && !power.lidInhibitActive && (power.batteryPct !== undefined || !power.onAc);
  const powerDetail = power
    ? [power.onAc ? "On AC" : "On battery", power.lidInhibitActive ? "lid guard active" : "lid guard inactive"].join(" · ")
    : null;
  const check = (id: string, label: string, state: "pending" | "running" | "ok" | "failed", detail: string | null) =>
    ({ id, label, state, detail });
  return { nodeId: node.id, checks: [
    // A listener or a local daemon status doesn't verify the platform-to-node connection.
    check("transport", "Transport", live ? "running" : "pending", reach ? (node.transport === "ssh" ? "Node reports SSH listening" : "Node reports Tailscale online") : null),
    check("identity", "Non-root identity", !live ? "pending" : node.host.uid === 0 ? "failed" : "ok",
      !live ? null : node.host.uid === 0 ? "Node reports root identity" : "Non-root · signed heartbeat"),
    check("engine", "Terminal engine", live ? "running" : "pending", null),
    check("capacity", "Capacity stream", capacity ? "ok" : "pending",
      capacity ? `${(capacity.memory.availableBytes / 1e9).toFixed(1)} GB free` : null),
    check("power", "Power guard", !power ? "pending" : unguardedLaptop ? "failed" : "ok", powerDetail),
  ] };
}
