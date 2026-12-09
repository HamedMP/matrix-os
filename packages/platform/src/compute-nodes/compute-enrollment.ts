import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { z } from "zod/v4";
import { ComputeNodeEnrollStartRequestSchema, ComputeNodeHostReportSchema, ComputeNodeIdSchema } from "@matrix-os/contracts/compute-nodes";
import type { PlatformDB } from "../db.js";
import { withAccountDeletionAdmission } from "../account-deletion/admission.js";
import { bindApprovedNetwork, retireNetworkBinding, type ApprovedNetworkBinding } from "./network-grants.js";
import { signedNetworkProof } from "./network-signature.js";
import { claimWizardPairCode } from "./wizard-pair-codes.js";

const host = ComputeNodeHostReportSchema.extend({ cpus: z.number().int().min(1).max(1024).optional() });
export const startSchema = ComputeNodeEnrollStartRequestSchema.extend({
  host, networkMode: z.literal("matrix_headscale").optional(),
}).refine(data => !data.networkMode || data.transport === "tailscale");
export const userCodeSchema = z.string().regex(/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/).transform(s => s.replace("-", ""));
type NetworkNode = ApprovedNetworkBinding & { publicKey: string; displayName: string };
const nodeFields = sql`id AS "nodeId", enrollment_id AS "enrollmentId", owner_id AS owner,
  ed25519_pubkey AS "publicKey", revision, display_name AS "displayName"`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export async function startComputeEnrollment(db: PlatformDB, data: z.infer<typeof startSchema>, prefix: string | null, origin: string) {
  const pub = Buffer.from(data.publicKey, "base64url");
  if (pub.length !== 32 || pub.toString("base64url") !== data.publicKey) return null;
  // A wizard code claims its owner-bound enrollment; an unknown or used code never starts a different one.
  if (data.pairCode) return startWizardEnrollment(db, data, data.pairCode, prefix, origin);
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 3; attempt++) {
    const userCode = Array.from(randomBytes(8), byte => alphabet[byte % 32]).join("");
    const deviceCode = randomBytes(32).toString("base64url");
    const id = randomUUID();
    // A node-initiated code never matches a live wizard code (those are stored with the dash).
    const result = await sql`INSERT INTO compute_node_enrollments
      (id,device_code_hash,user_code,public_key,host_meta,requester_prefix,transport,managed_network,requested_at,expires_at,status)
      SELECT ${id},${hash(deviceCode)},${userCode},${data.publicKey},${JSON.stringify(data.host)}::jsonb,
        ${prefix},${data.transport},${!!data.networkMode},now(),now()+interval '15 minutes','pending'
      WHERE NOT EXISTS (SELECT 1 FROM compute_node_pair_codes WHERE user_code = ${userCode.slice(0, 4) + "-" + userCode.slice(4)})
      ON CONFLICT DO NOTHING RETURNING id`.execute(db.executor);
    if (result.rows.length) return {
      userCode: userCode.slice(0,4) + "-" + userCode.slice(4), deviceCode,
      verificationUri: origin + "/pair", qrUri: origin + "/pair?code=" + userCode + "&s=" + id, expiresIn: 900, interval: 5,
    };
  }
  throw new Error("Enrollment unavailable");
}

/** Opens an enrollment bound to the wizard code's owner, claiming the code once in the same transaction. */
async function startWizardEnrollment(db: PlatformDB, data: z.infer<typeof startSchema>, pairCode: string, prefix: string | null, origin: string) {
  const deviceCode = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const userCode = pairCode.replace("-", "");
  const expiresAt = await db.transaction(async trx => {
    // The node must run what the wizard issued: same transport, and a compute-node footprint.
    const claim = await claimWizardPairCode(trx, pairCode, { transport: data.transport, footprint: data.footprint });
    if (!claim) return null;
    const result = await sql`INSERT INTO compute_node_enrollments
      (id,device_code_hash,user_code,public_key,host_meta,requester_prefix,transport,managed_network,requested_at,expires_at,status,bound_owner,wizard_options)
      VALUES (${id},${hash(deviceCode)},${userCode},${data.publicKey},${JSON.stringify(data.host)}::jsonb,
        ${prefix},${data.transport},${!!data.networkMode},now(),${claim.expiresAt},'pending',${claim.owner},${JSON.stringify(claim.options)}::jsonb)
      ON CONFLICT DO NOTHING RETURNING id`.execute(trx.executor);
    // A node-initiated enrollment already holds this code: refuse rather than bind two machines to it.
    if (!result.rows.length) throw new Error("Enrollment unavailable");
    return claim.expiresAt;
  });
  if (!expiresAt) return null;
  // The code keeps its original expiry; the node is told how much of it is left.
  const expiresIn = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  return { userCode: pairCode, deviceCode, verificationUri: origin + "/pair", qrUri: origin + "/pair?code=" + userCode + "&s=" + id, expiresIn, interval: 5 };
}

/**
 * The pending enrollment for a code, as one owner may see it: an enrollment bound to another
 * owner by a wizard code reads as missing (no tenant enumeration).
 */
export async function pendingComputeEnrollment(trx: PlatformDB, code: string, owner: string, lock = false) {
  return (await sql<{ id: string; public_key: string; host_meta: z.infer<typeof host>; transport: "ssh" | "tailscale";
    managed_network: boolean; requester_prefix: string | null; requested_at: Date; expires_at: Date }>`
    SELECT id, public_key, host_meta, transport, managed_network, requester_prefix, requested_at, expires_at
    FROM compute_node_enrollments WHERE user_code = ${code} AND status = 'pending' AND expires_at > clock_timestamp()
      AND (bound_owner IS NULL OR bound_owner = ${owner})
    ${lock ? sql`FOR UPDATE` : sql``}`.execute(trx.executor)).rows[0];
}

/** Denies a pending enrollment the owner may see; another owner's wizard enrollment reads as missing. */
export async function denyComputeEnrollment(db: PlatformDB, owner: string, code: string) {
  const result = await sql`UPDATE compute_node_enrollments SET status='denied' WHERE user_code=${code}
    AND expires_at > clock_timestamp() AND status='pending' AND (bound_owner IS NULL OR bound_owner = ${owner})
    RETURNING id`.execute(db.executor);
  return result.rows.length > 0;
}

export async function approveComputeEnrollment(db: PlatformDB, owner: string, code: string, managed: boolean) {
  return withAccountDeletionAdmission(db, owner, async trx => {
    const enrollment = await pendingComputeEnrollment(trx, code, owner, true);
    if (!enrollment) return "not_found" as const;
    if ((enrollment.managed_network && !managed) || (managed && enrollment.transport !== "tailscale")) {
      return "network_mode_mismatch" as const;
    }
    const nodeId = randomUUID();
    const display = enrollment.host_meta.hostname.slice(0, 64);
    const created = await sql`INSERT INTO compute_nodes(id,enrollment_id,owner_id,display_name,ed25519_pubkey,revision,paired_at)
      VALUES (${nodeId},${enrollment.id},${owner},${display},${enrollment.public_key},1,now())
      ON CONFLICT DO NOTHING RETURNING id`.execute(trx.executor);
    if (!created.rows.length) return "already_enrolled" as const;
    const updated = await sql`UPDATE compute_node_enrollments SET status='approved',managed_network=${managed},approved_by=${owner},approved_at=now()
      WHERE id=${enrollment.id} AND status='pending' AND expires_at > clock_timestamp() RETURNING id`.execute(trx.executor);
    if (!updated.rows.length) throw new Error("Enrollment expired");
    if (managed) await bindApprovedNetwork(trx, { enrollmentId: enrollment.id, nodeId, revision: 1, owner });
    return "approved" as const;
  });
}

export async function pollComputeEnrollment(db: PlatformDB, deviceCode: string, loginServer?: string) {
  const row = (await sql<{status: string; expired: boolean; managed: boolean; nodeId: string; ownerId: string; displayName: string; revision: number }>`
    SELECT e.status, e.managed_network AS managed, (e.expires_at <= now() OR n.revoked_at IS NOT NULL) AS expired,
      n.id AS "nodeId",n.owner_id AS "ownerId",n.display_name AS "displayName",n.revision
    FROM compute_node_enrollments e LEFT JOIN compute_nodes n ON n.enrollment_id=e.id
    WHERE e.device_code_hash=${hash(deviceCode)}`.execute(db.executor)).rows[0];
  if (!row || row.expired || row.status === "delivered") return { status: "expired" };
  if (row.status !== "approved") return { status: row.status };
  return { status: "ready", nodeId: row.nodeId, ownerId: row.ownerId, displayName: row.displayName, revision: row.revision,
    ...(row.managed && loginServer ? { tailscaleLoginServer: loginServer } : {}),
  };
}

type ComputeAdmission = { node: NetworkNode } | { error: "denied" | "revoked" } | { error: "clock_skew"; serverTimeMs: number };

export async function admitComputeRequest(db: PlatformDB, request: Request, body: Uint8Array,
  onVerified?: (trx: PlatformDB, node: NetworkNode, timestampMs: number) => Promise<void>): Promise<ComputeAdmission> {
  const id = ComputeNodeIdSchema.safeParse(request.headers.get("x-matrix-node-id"));
  if (!id.success) return { error: "denied" };
  return db.transaction(async trx => {
    const row = (await sql<NetworkNode & { revoked: boolean }>`SELECT ${nodeFields}, revoked_at IS NOT NULL AS revoked
      FROM compute_nodes WHERE id=${id.data} FOR UPDATE`.execute(trx.executor)).rows[0];
    if (!row) return { error: "denied" };
    const proof = signedNetworkProof(row, request, body, Date.now());
    if (!proof) return { error: "denied" };
    if (proof.error === "clock_skew") return proof;
    if (row.revoked) return { error: "revoked" };
    const stored = await sql`INSERT INTO compute_node_nonces (node_id,nonce,valid_until)
      VALUES (${row.nodeId},${proof.nonce},${proof.validUntil}) ON CONFLICT DO NOTHING RETURNING nonce`.execute(trx.executor);
    if (!stored.rows.length) return { error: "denied" };
    if (onVerified) await onVerified(trx, row, proof.timestampMs);
    await sql`UPDATE compute_node_enrollments SET status='delivered',delivered_at=now()
      WHERE id=${row.enrollmentId} AND status='approved'`.execute(trx.executor);
    return { node: row };
  });
}

export async function verifyComputeRequest(db: PlatformDB, request: Request, body: Uint8Array) {
  const result = await admitComputeRequest(db, request, body);
  return "node" in result ? result.node : null;
}

export async function revokeComputeNode(db: PlatformDB, nodeId: string, owner: string, confirmName: string) {
  return db.transaction(async trx => {
    const row = (await sql<NetworkNode>`SELECT ${nodeFields} FROM compute_nodes
      WHERE id=${nodeId} AND owner_id=${owner} AND display_name=${confirmName} FOR UPDATE`.execute(trx.executor)).rows[0];
    if (!row) return false;
    await sql`UPDATE compute_nodes SET revoked_at=now() WHERE id=${row.nodeId} AND revoked_at IS NULL`.execute(trx.executor);
    await retireNetworkBinding(trx, row);
    return true;
  });
}
