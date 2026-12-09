import { z } from "zod/v4";

/**
 * Bring your own computers (spec 2798 §3-§8, Figma 87.1-87.4). A compute node is a machine the owner
 * paired with the `matrix-node` agent. Pairing is a device-code flow: the node shows a code, the
 * owner approves it in Matrix, then five readiness checks run in order.
 */

const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const Timestamp = z.string().datetime();

export const ComputeOsSchema = z.enum(["linux", "macos", "windows_wsl", "raspberry_pi"]);
export type ComputeOs = z.infer<typeof ComputeOsSchema>;
export const ComputeFootprintSchema = z.enum(["lightweight", "full"]);
export const ComputeTransportSchema = z.enum(["tailscale", "ssh", "desktop_link", "tunnel"]);
export type ComputeTransport = z.infer<typeof ComputeTransportSchema>;
export const ComputeProfileSchema = z.enum(["standard", "low_ram", "shell_only"]);

/** `K7M4-P9Q2`: 8 characters from an unambiguous alphabet, 15 min TTL. */
export const PairingCodeSchema = z.string().regex(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);

export const InstallCommandRequestSchema = z.strictObject({
  os: ComputeOsSchema,
  footprint: ComputeFootprintSchema,
  transport: z.enum(["tailscale", "ssh"]),
  browserSidecar: z.boolean(),
  keepAwake: z.boolean(),
});
export type InstallCommandRequest = z.infer<typeof InstallCommandRequestSchema>;

export const InstallCommandSchema = z.strictObject({
  command: z.string().max(512),
  /** Published SHA-256 of the installer the command fetches. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  userCode: PairingCodeSchema,
  expiresAt: Timestamp,
});
export type InstallCommand = z.infer<typeof InstallCommandSchema>;

export const EnrollmentStatusSchema = z.enum(["pending", "approved", "denied", "delivered", "expired"]);
export type EnrollmentStatus = z.infer<typeof EnrollmentStatusSchema>;

/** What the owner sees before approving (87.2). */
export const PendingEnrollmentSchema = z.strictObject({
  userCode: PairingCodeSchema,
  hostname: z.string().max(64),
  os: ComputeOsSchema,
  arch: z.string().max(16),
  ramBytes: z.number().int().nonnegative(),
  diskFreeBytes: z.number().int().nonnegative(),
  uid: z.number().int().positive(),
  transport: ComputeTransportSchema,
  /** SHA-256 of the node's Ed25519 public key. */
  fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/=]{20,64}$/),
  /** /24 or /48 prefix of the requester. */
  ipPrefix: z.string().max(64),
  status: EnrollmentStatusSchema,
  expiresAt: Timestamp,
});
export type PendingEnrollment = z.infer<typeof PendingEnrollmentSchema>;

export const EnrollmentLookupRequestSchema = z.strictObject({ userCode: PairingCodeSchema });
export const EnrollmentDecisionRequestSchema = z.strictObject({ userCode: PairingCodeSchema, decision: z.enum(["approve", "deny"]) });

export const READINESS_CHECKS = ["transport", "identity", "engine", "capacity", "power"] as const;
export const ReadinessCheckIdSchema = z.enum(READINESS_CHECKS);
export const ReadinessCheckSchema = z.strictObject({
  id: ReadinessCheckIdSchema,
  label: z.string().max(60),
  state: z.enum(["pending", "running", "ok", "failed"]),
  detail: z.string().max(160).nullable(),
});
export type ReadinessCheck = z.infer<typeof ReadinessCheckSchema>;

export const ReadinessSchema = z.strictObject({ nodeId: Id, checks: z.array(ReadinessCheckSchema).length(READINESS_CHECKS.length) });
export type Readiness = z.infer<typeof ReadinessSchema>;

/** CJ-1 capacity sample, as streamed by the node. */
export const CapacitySampleSchema = z.strictObject({
  memory: z.strictObject({ totalBytes: z.number().int().nonnegative(), availableBytes: z.number().int().nonnegative(), swapUsedBytes: z.number().int().nonnegative() }),
  cpu: z.strictObject({ cores: z.number().int().positive(), load1m: z.number().nonnegative() }),
  disk: z.strictObject({ freeBytes: z.number().int().nonnegative() }),
  power: z.strictObject({ onAc: z.boolean(), batteryPct: z.number().min(0).max(100).nullable(), lidInhibitActive: z.boolean() }),
  maxConcurrentAgents: z.number().int().nonnegative(),
});
export type CapacitySample = z.infer<typeof CapacitySampleSchema>;

export const COMPUTE_ISSUE_KINDS = [
  "unsupported_arch", "missing_tools", "low_ram", "nat_unreachable", "code_expired", "code_denied", "host_key_changed", "device_policy", "asleep", "wsl_idle",
] as const;
export const ComputeIssueSchema = z.strictObject({
  kind: z.enum(COMPUTE_ISSUE_KINDS),
  /** Plain message that says how to fix it. */
  message: z.string().max(200),
  /** A command the owner can copy (`matrix node tailscale on`), when one fixes it. */
  fixCommand: z.string().max(200).nullable(),
});
export type ComputeIssue = z.infer<typeof ComputeIssueSchema>;

export const ComputeNodeSchema = z.strictObject({
  id: Id,
  displayName: z.string().min(1).max(64),
  os: ComputeOsSchema,
  arch: z.string().max(16),
  footprint: ComputeFootprintSchema,
  transport: ComputeTransportSchema,
  profile: ComputeProfileSchema,
  agentVersion: z.string().max(32),
  hasBrowser: z.boolean(),
  online: z.boolean(),
  lastSeenAt: Timestamp.nullable(),
  capacity: CapacitySampleSchema.nullable(),
  /** A fixable problem the node reported (87.4), or null. */
  issue: ComputeIssueSchema.nullable(),
  revision: z.number().int().nonnegative(),
});
export type ComputeNode = z.infer<typeof ComputeNodeSchema>;

export const ComputeNodeUpdateRequestSchema = z.strictObject({
  nodeId: Id,
  displayName: z.string().min(1).max(64).optional(),
  keepAwakeOnAc: z.boolean().optional(),
  baseRevision: z.number().int().nonnegative(),
});

/** Removing needs the typed name. */
export const ComputeNodeRemoveRequestSchema = z.strictObject({ nodeId: Id, confirmName: z.string().min(1).max(64), baseRevision: z.number().int().nonnegative() });

export const ComputeNodesErrorCodeSchema = z.enum(["not_found", "forbidden", "unavailable", "invalid_request", "conflict", "code_expired", "uid_mismatch", "rate_limited"]);
export type ComputeNodesErrorCode = z.infer<typeof ComputeNodesErrorCodeSchema>;
