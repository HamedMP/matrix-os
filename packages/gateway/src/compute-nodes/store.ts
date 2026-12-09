/**
 * Compute nodes in the owner's Postgres (spec 2798 §5.1, §6.2). The owner's side of pairing:
 * single-use pair codes the "Add a computer" command carries, enrollments a machine opened with one,
 * and the paired nodes. Every state change is one targeted statement (or one transaction) with its
 * guard in the WHERE clause: a code is consumed once, an enrollment is decided once and only before it
 * expires, and node edits carry the revision they were based on.
 */
import { createHash, randomInt, randomUUID } from "node:crypto";
import { sql, type ColumnType, type Kysely, type Selectable } from "kysely";
import type { CapacitySample, ComputeIssue, ComputeNode, ComputeOs, ComputeTransport, PendingEnrollment } from "@matrix-os/contracts/compute-nodes";

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type Json<T> = ColumnType<T, string, string>;

export interface ComputePairCodesTable {
  owner_id: string;
  user_code: string;
  options: Json<Record<string, unknown>>;
  created_at: Timestamp;
  expires_at: Timestamp;
}

export interface ComputeEnrollmentsTable {
  owner_id: string;
  user_code: string;
  public_key: string;
  fingerprint: string;
  host: Json<EnrollmentHost>;
  transport: string;
  requester_ip_prefix: string;
  status: string;
  node_id: string | null;
  created_at: Timestamp;
  expires_at: Timestamp;
  decided_at: Timestamp | null;
}

export interface ComputeNodesTable {
  id: string;
  owner_id: string;
  display_name: string;
  public_key: string;
  os: string;
  os_label: string;
  hardware_label: string | null;
  arch: string;
  footprint: string;
  transport: string;
  profile: string;
  agent_version: string;
  update_available: string | null;
  update_requested: string | null;
  has_browser: boolean;
  keep_awake_on_ac: boolean;
  latency_ms: number | null;
  running_agents: number;
  reclaimable_bytes: ColumnType<string | null, number | null, number | null>;
  engine_version: string | null;
  capacity: Json<CapacitySample | null>;
  issues: Json<ComputeIssue[]>;
  last_seen_at: Timestamp | null;
  paired_at: Timestamp;
  revoked_at: Timestamp | null;
  revision: number;
}

export interface ComputeNodesDatabase {
  compute_pair_codes: ComputePairCodesTable;
  compute_enrollments: ComputeEnrollmentsTable;
  compute_nodes: ComputeNodesTable;
}

export interface EnrollmentHost {
  hostname: string;
  os: ComputeOs;
  osLabel: string;
  arch: string;
  cpuCores: number;
  ramBytes: number;
  diskFreeBytes: number;
  uid: number;
  reachAddress: string | null;
  agentVersion: string;
}

export type ComputeStoreErrorCode = "not_found" | "conflict" | "code_expired" | "capacity" | "unavailable";
export class ComputeStoreError extends Error {
  constructor(readonly code: ComputeStoreErrorCode) {
    super(`Compute nodes ${code}`);
    this.name = "ComputeStoreError";
  }
}

/** Unambiguous alphabet (no 0/O, 1/I): the same as `PairingCodeSchema`. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIR_CODE_TTL_MS = 15 * 60_000;
/** A code younger than this is handed out again, so toggling options in the wizard does not mint new codes. */
export const PAIR_CODE_REUSE_MS = 10 * 60_000;
/** Spec 2798 §7.1: at most 20 open codes or enrollments per owner. */
export const MAX_OPEN_PER_OWNER = 20;
export const MAX_NODES_PER_OWNER = 256;

export function newUserCode(): string {
  const pick = () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${Array.from({ length: 4 }, pick).join("")}-${Array.from({ length: 4 }, pick).join("")}`;
}

/** `SHA256:<base64>` of the raw 32-byte Ed25519 key the node sent as base64url. */
export function publicKeyFingerprint(publicKeyBase64Url: string): string {
  const raw = Buffer.from(publicKeyBase64Url, "base64url");
  return `SHA256:${createHash("sha256").update(raw).digest("base64").replace(/=+$/, "")}`;
}

/** Idempotent; serialised by an advisory lock so concurrent gateway starts agree. */
export async function bootstrapComputeNodesDatabase(db: Kysely<ComputeNodesDatabase>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(279800001)`.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS compute_pair_codes (
        owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 256),
        user_code TEXT NOT NULL CHECK (user_code ~ '^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$'),
        options JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (owner_id, user_code)
      )
    `.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS compute_enrollments (
        owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 256),
        user_code TEXT NOT NULL CHECK (user_code ~ '^[A-Z0-9]{4}-[A-Z0-9]{4}$'),
        public_key TEXT NOT NULL CHECK (char_length(public_key) = 43),
        fingerprint TEXT NOT NULL CHECK (char_length(fingerprint) BETWEEN 8 AND 80),
        host JSONB NOT NULL,
        transport TEXT NOT NULL CHECK (transport IN ('ssh', 'tailscale')),
        requester_ip_prefix TEXT NOT NULL CHECK (char_length(requester_ip_prefix) <= 64),
        status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'delivered', 'expired')),
        node_id UUID,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        decided_at TIMESTAMPTZ,
        PRIMARY KEY (owner_id, user_code)
      )
    `.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS compute_nodes (
        id UUID PRIMARY KEY,
        owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 256),
        display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 64),
        public_key TEXT NOT NULL CHECK (char_length(public_key) = 43),
        os TEXT NOT NULL,
        os_label TEXT NOT NULL CHECK (char_length(os_label) <= 48),
        hardware_label TEXT CHECK (char_length(hardware_label) <= 32),
        arch TEXT NOT NULL CHECK (char_length(arch) <= 16),
        footprint TEXT NOT NULL CHECK (footprint IN ('lightweight', 'full')),
        transport TEXT NOT NULL CHECK (transport IN ('tailscale', 'ssh', 'desktop_link', 'tunnel')),
        profile TEXT NOT NULL CHECK (profile IN ('standard', 'low_ram', 'shell_only')),
        agent_version TEXT NOT NULL CHECK (char_length(agent_version) <= 32),
        update_available TEXT CHECK (char_length(update_available) <= 32),
        update_requested TEXT CHECK (char_length(update_requested) <= 32),
        has_browser BOOLEAN NOT NULL DEFAULT false,
        keep_awake_on_ac BOOLEAN NOT NULL DEFAULT false,
        latency_ms INTEGER CHECK (latency_ms >= 0),
        running_agents INTEGER NOT NULL DEFAULT 0 CHECK (running_agents >= 0),
        reclaimable_bytes BIGINT CHECK (reclaimable_bytes >= 0),
        engine_version TEXT CHECK (char_length(engine_version) <= 32),
        capacity JSONB,
        issues JSONB NOT NULL DEFAULT '[]'::jsonb,
        last_seen_at TIMESTAMPTZ,
        paired_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 0)
      )
    `.execute(trx);
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS compute_nodes_live_key ON compute_nodes (owner_id, public_key) WHERE revoked_at IS NULL`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS compute_nodes_owner ON compute_nodes (owner_id) WHERE revoked_at IS NULL`.execute(trx);
  });
}

export interface InstallOptions {
  footprint: "lightweight" | "full";
  transport: "tailscale" | "ssh";
  browserSidecar: boolean;
  keepAwake: boolean;
}

function toIso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

export class ComputeNodesStore {
  constructor(private readonly db: Kysely<ComputeNodesDatabase>, private readonly now: () => Date = () => new Date()) {}

  /** A live code for this owner, reusing one minted in the last 10 minutes. Expired rows are swept first. */
  async issuePairCode(ownerId: string, options: InstallOptions): Promise<{ userCode: string; expiresAt: string }> {
    const at = this.now();
    await this.sweep(ownerId, at);
    const reusable = await this.db.selectFrom("compute_pair_codes").select(["user_code", "expires_at"])
      .where("owner_id", "=", ownerId).where("created_at", ">", new Date(at.getTime() - PAIR_CODE_REUSE_MS))
      .orderBy("created_at", "desc").limit(1).executeTakeFirst();
    if (reusable) {
      await this.db.updateTable("compute_pair_codes").set({ options: JSON.stringify(options) })
        .where("owner_id", "=", ownerId).where("user_code", "=", reusable.user_code).execute();
      return { userCode: reusable.user_code, expiresAt: toIso(reusable.expires_at)! };
    }
    const open = await this.db.selectFrom("compute_pair_codes").select(sql<string>`count(*)`.as("total")).where("owner_id", "=", ownerId).executeTakeFirstOrThrow();
    if (Number(open.total) >= MAX_OPEN_PER_OWNER) throw new ComputeStoreError("capacity");
    const expiresAt = new Date(at.getTime() + PAIR_CODE_TTL_MS);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const userCode = newUserCode();
      const inserted = await this.db.insertInto("compute_pair_codes")
        .values({ owner_id: ownerId, user_code: userCode, options: JSON.stringify(options), created_at: at, expires_at: expiresAt })
        .onConflict((oc) => oc.columns(["owner_id", "user_code"]).doNothing())
        .returning("user_code").executeTakeFirst();
      if (inserted) return { userCode, expiresAt: expiresAt.toISOString() };
    }
    throw new ComputeStoreError("conflict");
  }

  /**
   * A machine opened an enrollment with a pair code (called by the node-facing enrollment route).
   * Consumes the code in the same transaction, so one code admits one machine.
   */
  async openEnrollment(ownerId: string, input: { userCode: string; publicKey: string; host: EnrollmentHost; transport: "ssh" | "tailscale"; requesterIpPrefix: string }): Promise<void> {
    const at = this.now();
    await this.db.transaction().execute(async (trx) => {
      const code = await trx.deleteFrom("compute_pair_codes")
        .where("owner_id", "=", ownerId).where("user_code", "=", input.userCode).where("expires_at", ">", at)
        .returning("expires_at").executeTakeFirst();
      if (!code) throw new ComputeStoreError("code_expired");
      await trx.insertInto("compute_enrollments").values({
        owner_id: ownerId, user_code: input.userCode, public_key: input.publicKey, fingerprint: publicKeyFingerprint(input.publicKey),
        host: JSON.stringify(input.host), transport: input.transport, requester_ip_prefix: input.requesterIpPrefix, status: "pending", node_id: null,
        created_at: at, expires_at: new Date(at.getTime() + PAIR_CODE_TTL_MS), decided_at: null,
      }).execute();
    });
  }

  /** The approval card for a pending, unexpired enrollment; anything else is not found. */
  async lookup(ownerId: string, userCode: string): Promise<PendingEnrollment> {
    const at = this.now();
    const row = await this.db.selectFrom("compute_enrollments").selectAll()
      .where("owner_id", "=", ownerId).where("user_code", "=", userCode).where("status", "=", "pending").where("expires_at", ">", at)
      .executeTakeFirst();
    if (!row) throw new ComputeStoreError("not_found");
    const host = row.host;
    return {
      userCode: row.user_code, hostname: host.hostname.slice(0, 64), os: host.os, osLabel: host.osLabel, arch: host.arch, cpuCores: host.cpuCores,
      ramBytes: host.ramBytes, diskFreeBytes: host.diskFreeBytes, uid: host.uid, transport: row.transport as ComputeTransport, reachAddress: host.reachAddress,
      fingerprint: row.fingerprint, handshakeVerified: true, ipPrefix: row.requester_ip_prefix, status: "pending", expiresAt: toIso(row.expires_at)!,
    };
  }

  /**
   * Approve or deny once. Approval creates the node in the same transaction; a second decision, an
   * expired code or another owner's code finds nothing to update.
   */
  async decide(ownerId: string, userCode: string, decision: "approve" | "deny"): Promise<{ status: "approved" | "denied"; nodeId: string | null }> {
    const at = this.now();
    return this.db.transaction().execute(async (trx) => {
      const nodeId = decision === "approve" ? randomUUID() : null;
      const row = await trx.updateTable("compute_enrollments")
        .set({ status: decision === "approve" ? "approved" : "denied", decided_at: at, node_id: nodeId })
        .where("owner_id", "=", ownerId).where("user_code", "=", userCode).where("status", "=", "pending").where("expires_at", ">", at)
        .returningAll().executeTakeFirst();
      if (!row) throw new ComputeStoreError("not_found");
      if (!nodeId) return { status: "denied" as const, nodeId: null };
      const live = await trx.selectFrom("compute_nodes").select(sql<string>`count(*)`.as("total")).where("owner_id", "=", ownerId).where("revoked_at", "is", null).executeTakeFirstOrThrow();
      if (Number(live.total) >= MAX_NODES_PER_OWNER) throw new ComputeStoreError("capacity");
      const host = row.host;
      await trx.insertInto("compute_nodes").values({
        id: nodeId, owner_id: ownerId, display_name: host.hostname.slice(0, 64) || "computer", public_key: row.public_key, os: host.os, os_label: host.osLabel,
        hardware_label: null, arch: host.arch, footprint: "lightweight", transport: row.transport, profile: host.ramBytes < 4e9 ? "low_ram" : "standard",
        agent_version: host.agentVersion, update_available: null, update_requested: null, has_browser: false, keep_awake_on_ac: false, latency_ms: null,
        running_agents: 0, reclaimable_bytes: null, engine_version: null, capacity: JSON.stringify(null), issues: JSON.stringify([]), last_seen_at: null,
        paired_at: at, revoked_at: null, revision: 1,
      }).execute();
      return { status: "approved" as const, nodeId };
    });
  }

  async list(ownerId: string): Promise<ComputeNode[]> {
    const rows = await this.db.selectFrom("compute_nodes").selectAll().where("owner_id", "=", ownerId).where("revoked_at", "is", null)
      .orderBy("paired_at", "asc").limit(MAX_NODES_PER_OWNER).execute();
    return rows.map((row) => this.toNode(row));
  }

  async get(ownerId: string, nodeId: string): Promise<{ node: ComputeNode; engineVersion: string | null }> {
    const row = await this.db.selectFrom("compute_nodes").selectAll().where("id", "=", nodeId).where("owner_id", "=", ownerId).where("revoked_at", "is", null).executeTakeFirst();
    if (!row) throw new ComputeStoreError("not_found");
    return { node: this.toNode(row), engineVersion: row.engine_version };
  }

  /** Rename, keep-awake and update requests, guarded by the base revision inside the UPDATE. */
  async update(ownerId: string, input: { nodeId: string; baseRevision: number; displayName?: string; keepAwakeOnAc?: boolean; requestUpdate?: true }): Promise<ComputeNode> {
    const row = await this.db.updateTable("compute_nodes")
      .set((eb) => ({
        revision: eb("revision", "+", 1),
        ...(input.displayName !== undefined ? { display_name: input.displayName } : {}),
        ...(input.keepAwakeOnAc !== undefined ? { keep_awake_on_ac: input.keepAwakeOnAc } : {}),
        ...(input.requestUpdate ? { update_requested: eb.ref("update_available") } : {}),
      }))
      .where("id", "=", input.nodeId).where("owner_id", "=", ownerId).where("revoked_at", "is", null).where("revision", "=", input.baseRevision)
      .returningAll().executeTakeFirst();
    if (!row) throw await this.missingOrStale(ownerId, input.nodeId);
    return this.toNode(row);
  }

  /** Revokes the node's key at once (its next signed request is refused). Files on the machine stay. */
  async remove(ownerId: string, input: { nodeId: string; confirmName: string; baseRevision: number }): Promise<void> {
    const row = await this.db.updateTable("compute_nodes")
      .set((eb) => ({ revoked_at: this.now(), revision: eb("revision", "+", 1) }))
      .where("id", "=", input.nodeId).where("owner_id", "=", ownerId).where("revoked_at", "is", null)
      .where("revision", "=", input.baseRevision).where("display_name", "=", input.confirmName)
      .returning("id").executeTakeFirst();
    if (!row) throw await this.missingOrStale(ownerId, input.nodeId);
  }

  private async missingOrStale(ownerId: string, nodeId: string): Promise<ComputeStoreError> {
    const exists = await this.db.selectFrom("compute_nodes").select("id").where("id", "=", nodeId).where("owner_id", "=", ownerId).where("revoked_at", "is", null).executeTakeFirst();
    return new ComputeStoreError(exists ? "conflict" : "not_found");
  }

  /** Drop expired codes and mark expired enrollments; bounded to this owner. */
  private async sweep(ownerId: string, at: Date): Promise<void> {
    await this.db.deleteFrom("compute_pair_codes").where("owner_id", "=", ownerId).where("expires_at", "<=", at).execute();
    await this.db.updateTable("compute_enrollments").set({ status: "expired" })
      .where("owner_id", "=", ownerId).where("status", "=", "pending").where("expires_at", "<=", at).execute();
  }

  private toNode(row: Selectable<ComputeNodesTable>): ComputeNode {
    return {
      id: row.id, displayName: row.display_name, os: row.os as ComputeOs, osLabel: row.os_label, hardwareLabel: row.hardware_label, arch: row.arch,
      footprint: row.footprint as ComputeNode["footprint"], transport: row.transport as ComputeTransport, latencyMs: row.latency_ms, profile: row.profile as ComputeNode["profile"],
      agentVersion: row.agent_version, updateAvailable: row.update_requested ? null : row.update_available, hasBrowser: row.has_browser, keepAwakeOnAc: row.keep_awake_on_ac,
      online: row.last_seen_at !== null && this.now().getTime() - new Date(row.last_seen_at).getTime() < 3 * 60_000,
      runningAgents: row.running_agents, reclaimableBytes: row.reclaimable_bytes === null ? null : Number(row.reclaimable_bytes),
      lastSeenAt: toIso(row.last_seen_at), capacity: row.capacity, issues: (row.issues ?? []).slice(0, 8), revision: row.revision,
    };
  }
}
