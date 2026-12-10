import { z } from "zod/v4";

/**
 * Bring your own computers (spec 2798 §3-§8, Figma 87.1-87.4). A compute node is a machine the owner
 * paired with the `matrix-node` agent. Pairing is a device-code flow: the node shows a code, the
 * owner approves it in Matrix, then five readiness checks run in order.
 *
 * These are the owner-facing shapes (Studio, CLI, mobile). The node's own wire format
 * (`enroll/start`, `enroll/poll`, signed heartbeats) is matrix-node's contract (stack #4244-#4250);
 * `fromNodeHost()` maps its host report onto these values.
 */

const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const Timestamp = z.string().datetime();
const Bytes = z.number().int().nonnegative();
/** Short display text: no control characters. */
const Label = (max: number) => z.string().max(max).regex(/^[^\p{Cc}]*$/u);

export const ComputeOsSchema = z.enum(["linux", "macos", "windows_wsl", "raspberry_pi"]);
export type ComputeOs = z.infer<typeof ComputeOsSchema>;
export const ComputeFootprintSchema = z.enum(["lightweight", "full"]);
export type ComputeFootprint = z.infer<typeof ComputeFootprintSchema>;
export const ComputeTransportSchema = z.enum(["tailscale", "ssh", "desktop_link", "tunnel"]);
export type ComputeTransport = z.infer<typeof ComputeTransportSchema>;
export const ComputeProfileSchema = z.enum(["standard", "low_ram", "shell_only"]);
export type ComputeProfile = z.infer<typeof ComputeProfileSchema>;

/** `K7M4-P9Q2`: 8 characters from an unambiguous alphabet, 15 min TTL. */
export const PairingCodeSchema = z.string().regex(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
export const PAIRING_CODE_TTL_SECONDS = 900;

export const InstallCommandRequestSchema = z.strictObject({
  os: ComputeOsSchema,
  footprint: ComputeFootprintSchema,
  transport: z.enum(["tailscale", "ssh"]),
  browserSidecar: z.boolean(),
  keepAwake: z.boolean(),
});
export type InstallCommandRequest = z.infer<typeof InstallCommandRequestSchema>;

export const InstallCommandSchema = z.strictObject({
  /** One line. Carries only the single-use pairing code, never a credential. */
  command: z.string().max(512),
  /** Published SHA-256 of the installer the command fetches. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  userCode: PairingCodeSchema,
  expiresAt: Timestamp,
});
export type InstallCommand = z.infer<typeof InstallCommandSchema>;

export const COMPUTE_NODE_INSTALLER_URL = "https://get.matrix-os.com";
/** matrix-node's default platform; a command for any other platform names it. */
export const COMPUTE_NODE_DEFAULT_PLATFORM_ORIGIN = "https://app.matrix-os.com";

/** Origins appear in pairing links and the install command. Keep them canonical and shell-safe. */
export function isComputeEnrollmentOrigin(value: string, allowHttpLoopback = false): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.origin !== value || !/^(?:[a-z0-9._-]+|\[[a-f0-9:]+\])$/i.test(url.hostname)) return false;
  if (url.protocol === "https:") return true;
  return allowHttpLoopback && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

/**
 * The one-line "Add a computer" command (spec 2798 §3.3). It carries only the single-use pair code:
 * no token, key or owner id. The installer verifies its own SHA-256 and signature (WS-2), then
 * `matrix-node` enrolls with the code at `platformOrigin`, a bare HTTPS origin or an explicitly enabled development loopback.
 */
export function buildComputeNodeInstallCommand(userCode: string, request: InstallCommandRequest, platformOrigin: string = COMPUTE_NODE_DEFAULT_PLATFORM_ORIGIN,
  options: { allowHttpLoopback?: boolean } = {}): string {
  const code = PairingCodeSchema.parse(userCode);
  if (!isComputeEnrollmentOrigin(platformOrigin, options.allowHttpLoopback)) throw new Error("Invalid platform origin");
  const flags = [
    "--join", `--pair ${code}`,
    request.transport === "tailscale" ? "--tailscale" : null,
    request.footprint === "full" ? "--full" : null,
    request.browserSidecar ? "--browser" : null,
    request.keepAwake ? "--keep-awake-ac" : null,
  ].filter(Boolean);
  const target = platformOrigin === COMPUTE_NODE_DEFAULT_PLATFORM_ORIGIN ? "" : `MATRIX_PLATFORM_URL=${platformOrigin} `;
  return `curl -fsSL ${COMPUTE_NODE_INSTALLER_URL} | ${target}sh -s -- ${flags.join(" ")}`;
}

export const EnrollmentStatusSchema = z.enum(["pending", "approved", "denied", "delivered", "expired"]);
export type EnrollmentStatus = z.infer<typeof EnrollmentStatusSchema>;

/** SHA-256 of the node's Ed25519 public key, `SHA256:<base64>`. */
export const NodeFingerprintSchema = z.string().regex(/^SHA256:[A-Za-z0-9+/=]{20,64}$/);

/** What the owner sees before approving (87.2). */
export const PendingEnrollmentSchema = z.strictObject({
  userCode: PairingCodeSchema,
  hostname: z.string().max(64),
  os: ComputeOsSchema,
  /** "Ubuntu 24.04", "macOS 15.2"; null when the node did not report a version (render "Unknown"). */
  osLabel: Label(48).nullable(),
  arch: z.string().max(16),
  /** Null when the node did not report it. */
  cpuCores: z.number().int().positive().max(65_536).nullable(),
  ramBytes: Bytes,
  diskFreeBytes: Bytes,
  uid: z.number().int().positive(),
  transport: ComputeTransportSchema,
  /** Tailscale IP or SSH host the owner's Matrix will use; null until the node reports one. */
  reachAddress: Label(64).nullable(),
  fingerprint: NodeFingerprintSchema,
  /** The node proved it holds the key behind the fingerprint; null while nothing checked it. */
  handshakeVerified: z.boolean().nullable(),
  /** Returned only when the Studio caller requests the private-network offer. */
  networkMode: z.literal("matrix_headscale").optional(),
  /** /24 or /48 prefix of the requester. */
  ipPrefix: z.string().max(64),
  status: EnrollmentStatusSchema,
  expiresAt: Timestamp,
});
export type PendingEnrollment = z.infer<typeof PendingEnrollmentSchema>;

export const EnrollmentLookupRequestSchema = z.strictObject({ userCode: PairingCodeSchema });
export const EnrollmentDecisionRequestSchema = z.strictObject({ userCode: PairingCodeSchema, decision: z.enum(["approve", "deny"]) });
export const StudioEnrollmentLookupRequestSchema = EnrollmentLookupRequestSchema.extend({ includeNetworkOffer: z.literal(true).optional() });
export const StudioEnrollmentDecisionRequestSchema = z.discriminatedUnion("decision", [
  z.strictObject({ userCode: PairingCodeSchema, decision: z.literal("approve"), networkMode: z.literal("matrix_headscale").optional() }),
  z.strictObject({ userCode: PairingCodeSchema, decision: z.literal("deny") }),
]);
export type StudioEnrollmentLookupRequest = z.infer<typeof StudioEnrollmentLookupRequestSchema>;
export type StudioEnrollmentDecisionRequest = z.infer<typeof StudioEnrollmentDecisionRequestSchema>;
export const EnrollmentDecisionSchema = z.strictObject({ status: EnrollmentStatusSchema, nodeId: Id.nullable() });
export type EnrollmentDecision = z.infer<typeof EnrollmentDecisionSchema>;

export const READINESS_CHECKS = ["transport", "identity", "engine", "capacity", "power"] as const;
export const ReadinessCheckIdSchema = z.enum(READINESS_CHECKS);
export type ReadinessCheckId = z.infer<typeof ReadinessCheckIdSchema>;
export const ReadinessCheckSchema = z.strictObject({
  id: ReadinessCheckIdSchema,
  label: z.string().max(60),
  state: z.enum(["pending", "running", "ok", "failed"]),
  /** "Tailscale direct · 22 ms": what the check saw. */
  detail: z.string().max(160).nullable(),
});
export type ReadinessCheck = z.infer<typeof ReadinessCheckSchema>;

export const ReadinessSchema = z.strictObject({ nodeId: Id, checks: z.array(ReadinessCheckSchema).length(READINESS_CHECKS.length) });
export type Readiness = z.infer<typeof ReadinessSchema>;

/** How the node measures memory pressure (matrix-node CJ-1). */
export const NodePressureSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("linux_psi"), someAvg10: z.number().min(0).max(100) }),
  z.strictObject({ kind: z.literal("macos_level"), macosLevel: z.enum(["normal", "warn", "critical"]) }),
  z.strictObject({ kind: z.literal("unknown") }),
]);
export type NodePressure = z.infer<typeof NodePressureSchema>;
export const PressureLevelSchema = z.enum(["ok", "pressured", "critical"]);
export type PressureLevel = z.infer<typeof PressureLevelSchema>;

/** CJ-1 capacity sample, as streamed by the node. */
export const CapacitySampleSchema = z.strictObject({
  memory: z.strictObject({ totalBytes: Bytes, availableBytes: Bytes, swapUsedBytes: Bytes }),
  pressure: NodePressureSchema,
  /** The node's CJ-7 verdict: `critical` pauses new placements on this machine. */
  pressureLevel: PressureLevelSchema,
  cpu: z.strictObject({ cores: z.number().int().positive(), load1m: z.number().nonnegative() }),
  disk: z.strictObject({ freeBytes: Bytes }),
  power: z.strictObject({ onAc: z.boolean(), batteryPct: z.number().min(0).max(100).nullable(), lidInhibitActive: z.boolean() }),
  maxConcurrentAgents: z.number().int().nonnegative(),
});
export type CapacitySample = z.infer<typeof CapacitySampleSchema>;

export const COMPUTE_ISSUE_KINDS = [
  "unsupported_arch", "missing_tools", "low_ram", "nat_unreachable", "path_not_set", "code_expired", "code_denied", "host_key_changed", "device_policy", "asleep", "wsl_idle",
] as const;
export const ComputeIssueKindSchema = z.enum(COMPUTE_ISSUE_KINDS);
export type ComputeIssueKind = z.infer<typeof ComputeIssueKindSchema>;
export const ComputeIssueSchema = z.strictObject({
  kind: ComputeIssueKindSchema,
  /** Plain message that says what happened ("Lid closed 14 m ago. 2 queued jobs held."). */
  message: z.string().max(200),
  /** A command the owner can copy (`matrix node tailscale on`), when one fixes it. */
  fixCommand: z.string().max(200).nullable(),
});
export type ComputeIssue = z.infer<typeof ComputeIssueSchema>;

export const ComputeNodeSchema = z.strictObject({
  id: Id,
  displayName: z.string().min(1).max(64),
  os: ComputeOsSchema,
  /** "Ubuntu 24.04", "macOS 15.2", "Raspberry Pi"; null when the node did not report a version. */
  osLabel: Label(48).nullable(),
  /** "Laptop", "Server", "M2 Pro", "arm64". */
  hardwareLabel: Label(32).nullable(),
  arch: z.string().max(16),
  footprint: ComputeFootprintSchema,
  transport: ComputeTransportSchema,
  /** Last round trip from the owner's Main computer. */
  latencyMs: z.number().int().nonnegative().nullable(),
  /** Null until the node reported a capacity sample. */
  profile: ComputeProfileSchema.nullable(),
  agentVersion: z.string().max(32),
  /** A newer signed matrix-node release the node can update to. */
  updateAvailable: z.string().max(32).nullable(),
  hasBrowser: z.boolean(),
  keepAwakeOnAc: z.boolean(),
  online: z.boolean(),
  /** Null while the node is offline or sent no capacity sample. */
  runningAgents: z.number().int().nonnegative().nullable(),
  /** Memory the owner can free from finished agents (shown under Needs you). */
  reclaimableBytes: Bytes.nullable(),
  lastSeenAt: Timestamp.nullable(),
  capacity: CapacitySampleSchema.nullable(),
  /** Fixable problems the node or its last check reported (87.4). */
  issues: z.array(ComputeIssueSchema).max(8),
  revision: z.number().int().nonnegative(),
});
export type ComputeNode = z.infer<typeof ComputeNodeSchema>;

export const ComputeNodeUpdateRequestSchema = z.strictObject({
  nodeId: Id,
  displayName: z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u).optional(),
  keepAwakeOnAc: z.boolean().optional(),
  /** Ask the node to install `updateAvailable` on its next heartbeat; running sessions survive. */
  requestUpdate: z.literal(true).optional(),
  baseRevision: z.number().int().nonnegative(),
});
export type ComputeNodeUpdateRequest = z.infer<typeof ComputeNodeUpdateRequestSchema>;

/** Removing needs the typed name. */
export const ComputeNodeRemoveRequestSchema = z.strictObject({ nodeId: Id, confirmName: z.string().min(1).max(64), baseRevision: z.number().int().nonnegative() });

export const ComputeNodesErrorCodeSchema = z.enum(["not_found", "forbidden", "unavailable", "invalid_request", "conflict", "code_expired", "uid_mismatch", "rate_limited"]);
export type ComputeNodesErrorCode = z.infer<typeof ComputeNodesErrorCodeSchema>;

/** The host report a `matrix-node` sends with `enroll/start` (matrix-node wire contract §1). */
export interface NodeHostReport {
  os: "linux" | "macos";
  arch: "x86_64" | "arm64" | "armv7";
  wsl: boolean;
}

/** Map the node's host report onto the owner-facing OS: WSL stays Windows, a 32-bit ARM Linux is a Pi. */
export function fromNodeHost(host: NodeHostReport): ComputeOs {
  if (host.wsl) return "windows_wsl";
  if (host.os === "macos") return "macos";
  return host.arch === "armv7" ? "raspberry_pi" : "linux";
}

export * from "#compute-nodes/node-wire";
