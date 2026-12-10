import type { VerifyComputeTransport } from "./transport-readiness.js";
// Studio's negotiated views of the one owner-bound compute enrollment and node (spec 2798 §3.3,
// Figma 87.1-87.3). Additive: the mobile/daemon bodies of the plain owner routes stay as they are.
// A fact the platform never observed is null here and renders as Unknown or Checking in Studio.
import { createHash } from "node:crypto";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql } from "kysely";
import { z } from "zod/v4";
import {
  ComputeNodeIdSchema, StudioEnrollmentDecisionRequestSchema, StudioEnrollmentLookupRequestSchema, fromNodeHost,
  type CapacitySample, type ComputeNode, type ComputeNodeCapacityReport, type ComputeNodeHostReport, type PendingEnrollment,
} from "@matrix-os/contracts/compute-nodes";
import type { PlatformDB } from "../db.js";
import { approveComputeEnrollment, denyComputeEnrollment, pendingComputeEnrollment, userCodeSchema } from "./compute-enrollment.js";
import { readOwnerComputeReadiness } from "./owner-readiness.js";

/** The platform's own "online" window, as owner readiness uses it. */
const ONLINE_WINDOW_MS = 180_000;
const MAX_NODES = 256;

type Owner = (c: Context) => Promise<string | Response>;
const limit = (maxSize: number) => bodyLimit({ maxSize, onError: c => c.json({ error: "too_large" }, 413) });
async function json(c: Context) {
  try { return await c.req.json(); }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
}

const WizardOptionsSchema = z.object({ footprint: z.enum(["lightweight", "full"]), browserSidecar: z.boolean(), keepAwake: z.boolean() }).partial();

function fingerprint(publicKey: string): string {
  return "SHA256:" + createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("base64").replace(/=+$/, "");
}

function capacitySample(report: ComputeNodeCapacityReport): CapacitySample {
  return {
    memory: { totalBytes: report.memory.totalBytes, availableBytes: report.memory.availableBytes, swapUsedBytes: report.memory.swapUsedBytes },
    pressure: report.pressure.kind === "linux_psi" ? { kind: "linux_psi", someAvg10: report.pressure.someAvg10 }
      : report.pressure.kind === "macos_level" ? { kind: "macos_level", macosLevel: report.pressure.macosLevel } : { kind: "unknown" },
    pressureLevel: report.pressureState.level,
    cpu: { cores: report.cpu.cores, load1m: report.cpu.load1m },
    disk: { freeBytes: report.disk.freeBytes },
    power: { onAc: report.power.onAc, batteryPct: report.power.batteryPct ?? null, lidInhibitActive: report.power.lidInhibitActive },
    maxConcurrentAgents: report.maxConcurrentAgents,
  };
}

interface NodeRow {
  id: string; displayName: string; revision: number; lastSeenAt: Date | null; agentVersion: string;
  capacity: ComputeNodeCapacityReport | null; host: ComputeNodeHostReport; transport: "ssh" | "tailscale"; wizardOptions: unknown;
  /** As the latest heartbeat described the machine; null when it did not (older node, WSL, no chassis type). */
  osLabel: string | null; machineType: string | null;
}

const MACHINE_LABEL: Readonly<Record<string, string>> = { laptop: "Laptop", desktop: "Desktop", server: "Server", virtual: "Virtual machine" };

function studioNode(row: NodeRow, now: number): ComputeNode {
  const options = WizardOptionsSchema.safeParse(row.wizardOptions ?? {});
  const chosen = options.success ? options.data : {};
  const online = row.lastSeenAt !== null && now - row.lastSeenAt.getTime() < ONLINE_WINDOW_MS;
  const capacity = online && row.capacity ? row.capacity : null;
  return {
    id: row.id, displayName: row.displayName, os: fromNodeHost(row.host), osLabel: row.osLabel,
    hardwareLabel: row.machineType ? MACHINE_LABEL[row.machineType] ?? null : null, arch: row.host.arch,
    footprint: chosen.footprint ?? "lightweight", transport: row.transport, latencyMs: null,
    profile: capacity?.profile ?? null, agentVersion: row.agentVersion, updateAvailable: null,
    hasBrowser: chosen.browserSidecar ?? false, keepAwakeOnAc: chosen.keepAwake ?? false, online,
    runningAgents: capacity ? capacity.agentFootprints.length : null, reclaimableBytes: null,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null, capacity: capacity ? capacitySample(capacity) : null, issues: [], revision: row.revision,
  };
}

async function ownerNodes(db: PlatformDB, owner: string): Promise<NodeRow[]> {
  return (await sql<NodeRow>`SELECT n.id, n.display_name AS "displayName", n.revision, n.last_seen_at AS "lastSeenAt",
      coalesce(n.agent_version, e.host_meta->>'agentVersion') AS "agentVersion", n.capacity, e.host_meta AS host, e.transport,
      e.wizard_options AS "wizardOptions", n.os_label AS "osLabel", n.machine_type AS "machineType"
    FROM compute_nodes n JOIN compute_node_enrollments e ON n.enrollment_id = e.id
    WHERE n.owner_id = ${owner} AND n.revoked_at IS NULL
    ORDER BY n.paired_at DESC, n.id LIMIT ${MAX_NODES}`.execute(db.executor)).rows;
}

async function nodeForCode(db: PlatformDB, owner: string, userCode: string): Promise<string | null> {
  return (await sql<{ id: string }>`SELECT n.id FROM compute_nodes n JOIN compute_node_enrollments e ON n.enrollment_id = e.id
    WHERE e.user_code = ${userCode} AND n.owner_id = ${owner} AND n.revoked_at IS NULL LIMIT 1`.execute(db.executor)).rows[0]?.id ?? null;
}

/** Registers the Studio projections on the enrollment app, behind its owner mount. */
export function registerStudioComputeProjections(app: Hono, deps: { db: PlatformDB; owner: Owner; verifyTransport?: VerifyComputeTransport; managedNetworkAvailable: boolean; now?: () => number }) {
  const now = deps.now ?? Date.now;
  app.post("/api/auth/compute-enrollments/studio/lookup", limit(4096), async c => {
    const who = await deps.owner(c);
    if (typeof who !== "string") return who;
    const request = StudioEnrollmentLookupRequestSchema.safeParse(await json(c));
    if (!request.success) return c.json({ error: "invalid_request" }, 400);
    // Stored without the dash, as the plain owner routes store and read it.
    const row = await pendingComputeEnrollment(deps.db, userCodeSchema.parse(request.data.userCode), who);
    if (!row) return c.json({ error: "not_found" }, 404);
    const host = row.host_meta;
    // Studio never offers a root machine for approval; the plain lookup still reports it as nonRoot: false.
    if (host.uid === 0) return c.json({ error: "forbidden" }, 403);
    const pending: PendingEnrollment = {
      userCode: request.data.userCode, hostname: host.hostname.slice(0, 64), os: fromNodeHost(host), osLabel: null, arch: host.arch,
      cpuCores: host.cpus ?? null, ramBytes: host.ramBytes, diskFreeBytes: host.diskFreeBytes, uid: host.uid, transport: row.transport,
      reachAddress: null, fingerprint: fingerprint(row.public_key), handshakeVerified: null,
      ...(request.data.includeNetworkOffer && deps.managedNetworkAvailable && row.transport === "tailscale"
        ? { networkMode: "matrix_headscale" as const } : {}),
      ipPrefix: row.requester_prefix ?? "Unavailable", status: "pending", expiresAt: row.expires_at.toISOString(),
    };
    return c.json(pending);
  });
  app.post("/api/auth/compute-enrollments/studio/decide", limit(4096), async c => {
    const who = await deps.owner(c);
    if (typeof who !== "string") return who;
    const request = StudioEnrollmentDecisionRequestSchema.safeParse(await json(c));
    if (!request.success) return c.json({ error: "invalid_request" }, 400);
    const { decision } = request.data;
    const userCode = userCodeSchema.parse(request.data.userCode);
    if (decision === "deny") {
      return await denyComputeEnrollment(deps.db, who, userCode) ? c.json({ status: "denied", nodeId: null }) : c.json({ error: "not_found" }, 404);
    }
    const managed = request.data.networkMode === "matrix_headscale";
    if (managed && !deps.managedNetworkAvailable) return c.json({ error: "unavailable" }, 503);
    const result = await approveComputeEnrollment(deps.db, who, userCode, managed);
    if (result !== "approved") return c.json({ error: result }, result === "not_found" ? 404 : 409);
    return c.json({ status: "approved", nodeId: await nodeForCode(deps.db, who, userCode) });
  });
  app.get("/api/auth/compute-nodes/studio", async c => {
    const who = await deps.owner(c);
    if (typeof who !== "string") return who;
    const at = now();
    return c.json({ items: (await ownerNodes(deps.db, who)).map(row => studioNode(row, at)) });
  });
  app.get("/api/auth/compute-nodes/studio/:nodeId/readiness", async c => {
    const who = await deps.owner(c);
    if (typeof who !== "string") return who;
    const id = ComputeNodeIdSchema.safeParse(c.req.param("nodeId"));
    if (!id.success) return c.json({ error: "invalid_request" }, 400);
    const readiness = await readOwnerComputeReadiness(deps.db, who, id.data, deps.verifyTransport);
    return readiness ? c.json(readiness) : c.json({ error: "not_found" }, 404);
  });
}
