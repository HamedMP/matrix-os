import type { VerifyComputeTransport, TransportState } from "./transport-readiness.js";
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
  engineVersion: string | null;
  capacity: ComputeNodeCapacityReport | null;
  reach: ComputeNodeReach | null;
}

function observations(db: PlatformDB, owner: string, id?: string) {
  return sql<NodeObservation>`SELECT n.id, n.display_name AS "displayName", n.revision,
    n.paired_at AS "pairedAt", n.last_seen_at AS "lastSeenAt", n.capacity, n.reach, n.engine_version AS "engineVersion",
    coalesce(n.agent_version, e.host_meta->>'agentVersion') AS "agentVersion", e.host_meta AS host, e.transport
    FROM compute_nodes n JOIN compute_node_enrollments e ON n.enrollment_id=e.id
    WHERE n.owner_id=${owner} AND n.revoked_at IS NULL ${id ? sql`AND n.id=${id}` : sql``}
    ORDER BY n.paired_at DESC, n.id LIMIT 256`.execute(db.executor);
}

export async function listOwnerComputeNodes(db: PlatformDB, owner: string) {
  const { rows } = await observations(db, owner);
  return { nodes: rows.map(({ reach: _reach, engineVersion: _engine, ...node }) => node) };
}

// Spec 2798 checks the supervised herdr-core release, independently of matrix-node's own version.
const EXPECTED_ENGINE_VERSION = '0.1.23';

function transportCheck(node: NodeObservation, live: boolean, proof: TransportState) {
  const base = { id: 'transport', label: 'Transport' };
  if (!live) return { ...base, state: 'pending', detail: null };
  const ssh = node.transport === 'ssh';
  if (proof === 'verified') return { ...base, state: 'ok', detail: ssh ? 'SSH login and host key verified' : 'Tailscale round trip verified' };
  if (proof === 'failed') return { ...base, state: 'failed', detail: ssh ? 'Check the authorized SSH login and host key' : 'Check the configured Tailscale peer' };
  const reported = ssh ? node.reach?.ssh?.listening && node.reach.ssh.hostKeys.length > 0 : node.reach?.tailscale?.online;
  return { ...base, state: 'running', detail: reported ? (ssh ? 'Node reports SSH listening' : 'Node reports Tailscale online') : null };
}

const isLive = (node: NodeObservation) => node.lastSeenAt !== null && Date.now() - node.lastSeenAt.getTime() < 180_000;

export async function readOwnerComputeReadiness(db: PlatformDB, owner: string, id: string, verify?: VerifyComputeTransport) {
  let { rows: [node] } = await observations(db, owner, id);
  if (!node) return null;
  let proof: TransportState = 'checking';
  if (verify && isLive(node)) {
    proof = await verify({ owner, nodeId: id, revision: node.revision, transport: node.transport });
    if (proof !== 'checking') {
      const { rows: [current] } = await observations(db, owner, id);
      if (!current) return null;
      if (!isLive(current) || node.revision !== current.revision || node.transport !== current.transport) proof = 'checking';
      node = current;
    }
  }
  const live = isLive(node);
  const capacity = live ? node.capacity : null;
  const power = capacity?.power;
  const unguardedLaptop = power && !power.lidInhibitActive && (power.batteryPct !== undefined || !power.onAc);
  const powerDetail = power
    ? [power.onAc ? "On AC" : "On battery", power.lidInhibitActive ? "lid guard active" : "lid guard inactive"].join(" · ")
    : null;
  const check = (id: string, label: string, state: "pending" | "running" | "ok" | "failed", detail: string | null) =>
    ({ id, label, state, detail });
  const engine = live ? node.engineVersion : null;
  const incompatible = engine !== null && engine !== EXPECTED_ENGINE_VERSION;
  return { nodeId: node.id, checks: [
    transportCheck(node, live, proof),
    check("identity", "Non-root identity", !live ? "pending" : node.host.uid === 0 ? "failed" : "ok",
      !live ? null : node.host.uid === 0 ? "Node reports root identity" : "Non-root · signed heartbeat"),
    check("engine", "Terminal engine", !live ? "pending" : !engine ? "running" : incompatible ? "failed" : "ok",
      incompatible ? `herdr-core ${engine} · expected ${EXPECTED_ENGINE_VERSION}` : engine ? `herdr-core ${engine}` : null),
    check("capacity", "Capacity stream", capacity ? "ok" : "pending",
      capacity ? `${(capacity.memory.availableBytes / 1e9).toFixed(1)} GB free` : null),
    check("power", "Power guard", !power ? "pending" : unguardedLaptop ? "failed" : "ok", powerDetail),
  ] };
}
