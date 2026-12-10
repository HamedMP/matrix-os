import { z } from "zod/v4";

/**
 * Wire contract between `matrix-node` (the Rust compute node in
 * `crates/matrix-node`) and the platform: spec 2798 §5.2 and §6.2, and the
 * CJ-1 capacity payload from the 2782 capacity addendum.
 *
 * The node is tested against the same fixtures as these schemas
 * (`crates/matrix-node/tests/fixtures/`), so a change on either side that
 * breaks the other fails a test.
 */

/** Domain separation for every request a paired node signs. */
export const COMPUTE_NODE_SIGNING_DOMAIN = "matrix-compute-node-v1";

export const COMPUTE_NODE_HEADERS = {
  nodeId: "x-matrix-node-id",
  timestamp: "x-matrix-node-timestamp",
  nonce: "x-matrix-node-nonce",
  signature: "x-matrix-node-signature",
} as const;

export const COMPUTE_NODE_ROUTES = {
  enrollStart: "/api/compute-nodes/enroll/start",
  enrollPoll: "/api/compute-nodes/enroll/poll",
  heartbeat: "/api/compute-nodes/heartbeat",
  self: "/api/compute-nodes/self",
} as const;

/** Body limits for `bodyLimit` on each route (spec 2798 §5.2). */
export const COMPUTE_NODE_BODY_LIMITS = {
  enrollStart: 8 * 1024,
  enrollPoll: 4 * 1024,
  heartbeat: 16 * 1024,
  self: 4 * 1024,
} as const;

export const COMPUTE_NODE_ENROLLMENT_TTL_SECONDS = 900;
export const COMPUTE_NODE_HEARTBEAT_ACTIVE_SECONDS = 15;
export const COMPUTE_NODE_HEARTBEAT_IDLE_SECONDS = 60;
/** A signed request whose timestamp is further off than this is refused. */
export const COMPUTE_NODE_CLOCK_SKEW_MS = 5 * 60 * 1000;

const BYTES = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;
/** No control, zero-width or direction-changing characters; no outer spaces. */
const DISPLAY_TEXT = /^(?!\s)[^\p{Cc}​-‏‪-‮⁦-⁩﻿]{1,64}(?<!\s)$/u;

export const ComputeNodeIdSchema = z.uuid();
export const ComputeNodeOwnerIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const ComputeNodeDisplayNameSchema = z.string().regex(DISPLAY_TEXT);
export const ComputeNodePublicKeySchema = z.string().regex(BASE64URL_32_BYTES);
export const ComputeNodeDeviceCodeSchema = z.string().regex(BASE64URL_32_BYTES);
export const ComputeNodeUserCodeSchema = z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
export const ComputeNodeAgentVersionSchema = z.string().regex(/^[0-9A-Za-z._+-]{1,64}$/);
export const ComputeNodeArchSchema = z.enum(["x86_64", "arm64", "armv7"]);
export const ComputeNodeTransportSchema = z.enum(["ssh", "tailscale"]);

export const ComputeNodeHostReportSchema = z.object({
  hostname: z.string().regex(/^[A-Za-z0-9._-]{1,253}$/),
  os: z.enum(["linux", "macos"]),
  arch: ComputeNodeArchSchema,
  ramBytes: BYTES,
  diskFreeBytes: BYTES,
  uid: z.number().int().min(0).max(0xffff_ffff),
  agentVersion: ComputeNodeAgentVersionSchema,
  wsl: z.boolean(),
}).strict();
export type ComputeNodeHostReport = z.infer<typeof ComputeNodeHostReportSchema>;

export const ComputeNodeEnrollStartRequestSchema = z.object({
  publicKey: ComputeNodePublicKeySchema,
  host: ComputeNodeHostReportSchema,
  footprint: z.literal("lightweight"),
  transport: ComputeNodeTransportSchema,
  /** The code from the "Add a computer" wizard, when the owner started there. */
  pairCode: ComputeNodeUserCodeSchema.optional(),
}).strict();
export type ComputeNodeEnrollStartRequest = z.infer<typeof ComputeNodeEnrollStartRequestSchema>;

/** Printable, and with no percent-escapes: an opaque handle needs none. */
const PAIRING_URI = z.url().max(512).regex(/^https?:\/\/[\x21-\x24\x26-\x7e]+$/);

/**
 * The node refuses this reply unless both URIs are printable, are on the
 * platform origin it sent the request to (the owner signs in on that page),
 * and neither contains `deviceCode`: the QR code must carry an opaque
 * handle, never the polling secret.
 */
export const ComputeNodeEnrollStartResponseSchema = z.object({
  deviceCode: ComputeNodeDeviceCodeSchema,
  userCode: ComputeNodeUserCodeSchema,
  verificationUri: PAIRING_URI,
  qrUri: PAIRING_URI,
  expiresIn: z.number().int().positive(),
  interval: z.number().int().positive(),
}).strict().refine(
  (value) => !value.verificationUri.includes(value.deviceCode) && !value.qrUri.includes(value.deviceCode),
  { message: "Pairing URIs must not contain the device code" },
);
export type ComputeNodeEnrollStartResponse = z.infer<typeof ComputeNodeEnrollStartResponseSchema>;

export const ComputeNodeEnrollPollRequestSchema = z.object({ deviceCode: ComputeNodeDeviceCodeSchema }).strict();

/**
 * The private network (Matrix's own Headscale) a node may join to be
 * reachable: `https://host[:port]`, nothing after it. An address, not a
 * secret: the single-use key to join is handed over separately and never
 * travels in this reply.
 */
export const ComputeNodeTailscaleLoginServerSchema = z
  .string()
  .max(261)
  .regex(/^https:\/\/[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/);

/** No secret is delivered on `ready`: the node authenticates with its own key. */
export const ComputeNodeEnrollPollResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }).strict(),
  z.object({ status: z.literal("slow_down") }).strict(),
  z.object({ status: z.literal("expired") }).strict(),
  z.object({ status: z.literal("denied") }).strict(),
  z.object({
    status: z.literal("ready"),
    nodeId: ComputeNodeIdSchema,
    ownerId: ComputeNodeOwnerIdSchema,
    displayName: ComputeNodeDisplayNameSchema,
    revision: z.number().int().min(0),
    tailscaleLoginServer: ComputeNodeTailscaleLoginServerSchema.optional(),
  }).strict(),
]);
export type ComputeNodeEnrollPollResponse = z.infer<typeof ComputeNodeEnrollPollResponseSchema>;

// --- CJ-1 capacity payload -------------------------------------------------
// These objects are not `.strict()`: a newer node may report more than an
// older platform knows, and its heartbeats must still be accepted.

export const ComputeNodeMemorySchema = z.object({
  totalBytes: BYTES,
  availableBytes: BYTES,
  swapTotalBytes: BYTES,
  swapUsedBytes: BYTES,
  swapGrowthBytesPerMin: BYTES,
});

const PERCENT = z.number().min(0).max(100);

export const ComputeNodePressureSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("linux_psi"), someAvg10: PERCENT, fullAvg10: PERCENT }),
  z.object({ kind: z.literal("macos_level"), macosLevel: z.enum(["normal", "warn", "critical"]) }),
  z.object({ kind: z.literal("unknown") }),
]);

export const ComputeNodePressureLevelSchema = z.enum(["ok", "pressured", "critical"]);
export const ComputeNodePressureReasonSchema = z.enum([
  "psi_some", "psi_full", "swap_growth", "low_available", "swap_nearly_full", "macos_warn", "macos_critical",
]);

/** The node's own CJ-7 verdict, from its sustained-condition tracking. */
export const ComputeNodePressureStateSchema = z.object({
  level: ComputeNodePressureLevelSchema,
  reasons: z.array(ComputeNodePressureReasonSchema).max(8),
});

export const ComputeNodeAgentFootprintSchema = z.object({
  /** The agent node's id, from the `MATRIX_AGENT_NODE_ID` its processes inherit. */
  nodeId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  rssBytes: BYTES,
});

export const ComputeNodeProfileSchema = z.enum(["standard", "low_ram", "shell_only"]);

export const ComputeNodeCapacityReportSchema = z.object({
  sampledAt: z.iso.datetime(),
  memory: ComputeNodeMemorySchema,
  pressure: ComputeNodePressureSchema,
  pressureState: ComputeNodePressureStateSchema,
  cpu: z.object({ cores: z.number().int().min(1).max(65_536), load1m: z.number().min(0).max(1_000_000) }),
  disk: z.object({ freeBytes: BYTES, mount: z.string().min(1).max(4096) }),
  power: z.object({
    onAc: z.boolean(),
    batteryPct: z.number().int().min(0).max(100).optional(),
    lidInhibitActive: z.boolean(),
  }),
  agentFootprints: z.array(ComputeNodeAgentFootprintSchema).max(1024),
  profile: ComputeNodeProfileSchema,
  maxConcurrentAgents: z.number().int().min(0).max(64),
});
export type ComputeNodeCapacityReport = z.infer<typeof ComputeNodeCapacityReportSchema>;

/** How the owner's Matrix can reach the machine (spec 2798 CI-D2). */
export const ComputeNodeReachSchema = z.object({
  user: z.string().regex(/^(?!-)[A-Za-z0-9_.-]{1,64}$/).optional(),
  ssh: z.object({
    listening: z.boolean(),
    hostKeys: z.array(z.object({
      algorithm: z.string().regex(/^(?:ssh-|ecdsa-sha2-)[\x21-\x7e]{1,58}$/),
      /** `SHA256:<base64>`, the value to pin in `known_hosts` checks. */
      fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/),
    })).max(8),
  }).optional(),
  tailscale: z.object({
    online: z.boolean(),
    ips: z.array(z.union([z.ipv4(), z.ipv6()])).max(4),
    dnsName: z.string().regex(/^(?![.-])[A-Za-z0-9.-]{1,253}$/).optional(),
  }).optional(),
});
export type ComputeNodeReach = z.infer<typeof ComputeNodeReachSchema>;

/** Issued by the platform when the owner approves a machine as a full host (spec 2707 shape). */
export const ComputeNodeRuntimeSlotSchema = z.string().regex(/^owned-[0-9a-f]{8}$/);

/**
 * What a node that holds a full-host grant says about it in every signed
 * heartbeat. A node that holds the identity and runs no gateway says
 * `granted`, with no connection epoch. The operational states are the
 * platform's (`ComputeNodeHostHeartbeatSchema` in `node-wire.ts` on the
 * fidelity branch) and always carry the gateway's connection epoch.
 */
const hostEpochSchema = z.number().int().positive().max(2147483647);
export const ComputeNodeFullHostReportSchema = z.union([
  // The node holds the identity and runs no gateway: nothing to number yet.
  z.strictObject({
    runtimeSlot: ComputeNodeRuntimeSlotSchema,
    hostEpoch: hostEpochSchema,
    state: z.literal("granted"),
  }),
  // The node runs the gateway: every report names the connection it is about.
  z.strictObject({
    runtimeSlot: ComputeNodeRuntimeSlotSchema,
    hostEpoch: hostEpochSchema,
    connectionEpoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    state: z.enum(["off", "starting", "ready", "draining", "failing", "blocked_by_policy", "not_paired", "no_slot"]),
  }),
]);
export type ComputeNodeFullHostReport = z.infer<typeof ComputeNodeFullHostReportSchema>;

/** Printable ASCII: the node strips everything else before sending. */
export const ComputeNodeOsLabelSchema = z.string().regex(/^[\x21-\x7e](?:[\x20-\x7e]{0,46}[\x21-\x7e])?$/);
export const ComputeNodeMachineTypeSchema = z.enum(["laptop", "desktop", "server", "virtual"]);
export type ComputeNodeMachineType = z.infer<typeof ComputeNodeMachineTypeSchema>;

export const ComputeNodeHeartbeatRequestSchema = z.object({
  agentVersion: ComputeNodeAgentVersionSchema,
  uptimeSec: z.number().int().min(0).max(10 * 365 * 86_400),
  capacity: ComputeNodeCapacityReportSchema,
  reach: ComputeNodeReachSchema,
  /** Present when the smallest agent footprints were dropped to fit the body limit. */
  agentFootprintsTruncated: z.literal(true).optional(),
  host: ComputeNodeFullHostReportSchema.optional(),
  /** What the owner would call the system: "Ubuntu 24.04", "macOS 15.2". */
  osLabel: ComputeNodeOsLabelSchema.optional(),
  /** Left out when the machine does not say (a single-board computer, WSL). */
  machineType: ComputeNodeMachineTypeSchema.optional(),
  /** The herdr-core the node keeps running; left out while none runs. */
  engineVersion: ComputeNodeAgentVersionSchema.optional(),
});
export type ComputeNodeHeartbeatRequest = z.infer<typeof ComputeNodeHeartbeatRequestSchema>;

/** `displayName` lets the node follow a rename made in Matrix. */
export const ComputeNodeHeartbeatResponseSchema = z.object({
  status: z.literal("ok"),
  displayName: ComputeNodeDisplayNameSchema.optional(),
  /** The owner or the platform took the node's full-host grant back. */
  host: z.literal("withdrawn").optional(),
}).strict();

/**
 * Rejection bodies the node acts on (with 401, 403, 404 or 410).
 * `revoked` stops it for good and, on disconnect, lets it delete its key.
 * `clock_skew` makes it retry once, signing with `serverTimeMs` as its clock.
 * Any other rejection, or one without this body, is retried with back-off:
 * the node never treats a bare status code as proof it was removed. A 200
 * only counts as delivered when its body is `ComputeNodeHeartbeatResponseSchema`.
 */
export const ComputeNodeAuthErrorSchema = z.discriminatedUnion("error", [
  z.object({ error: z.literal("revoked") }).strict(),
  z.object({ error: z.literal("clock_skew"), serverTimeMs: z.number().int().positive() }).strict(),
]);

/**
 * `DELETE /api/compute-nodes/self` success body. The node deletes its key
 * only on this exact confirmation (or an explicit `revoked` rejection),
 * never on a bare 2xx.
 */
export const ComputeNodeSelfRevokeResponseSchema = z.object({ status: z.literal("revoked") }).strict();

export const ComputeNodeSignedHeadersSchema = z.object({
  nodeId: ComputeNodeIdSchema,
  timestampMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});

export interface ComputeNodeSigningInput {
  /** From the platform's own `compute_nodes` row, never from the request. */
  ownerId: string;
  nodeId: string;
  revision: number;
  nonce: string;
  timestampMs: number;
  method: "POST" | "DELETE";
  path: string;
  /** Lowercase hex SHA-256 of the exact request body bytes (empty body included). */
  bodySha256: string;
}

/**
 * The exact string a node signs with Ed25519. Verify the request's signature
 * against the UTF-8 bytes of this value and the node's stored public key.
 */
export function computeNodeSigningMessage(input: ComputeNodeSigningInput): string {
  return JSON.stringify([
    COMPUTE_NODE_SIGNING_DOMAIN,
    input.ownerId,
    input.nodeId,
    input.revision,
    input.nonce,
    input.timestampMs,
    input.method,
    input.path,
    input.bodySha256,
  ]);
}

// --- Release manifest (matrix-node self-update) -----------------------------

export const MATRIX_NODE_TARGETS = [
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-unknown-linux-musl",
  "aarch64-unknown-linux-musl",
  "armv7-unknown-linux-musleabihf",
] as const;
export const MatrixNodeTargetSchema = z.enum(MATRIX_NODE_TARGETS);

/** Prefixed to the manifest bytes before the release key signs them. */
export const MATRIX_NODE_RELEASE_SIGNING_DOMAIN = "matrix-node-release-v1\n";
export const MATRIX_NODE_RELEASE_MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MATRIX_GATEWAY_RELEASE_MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;

export const MatrixNodeReleaseChannelSchema = z.enum(["stable", "preview"]);
export const MatrixNodeVersionSchema = z.string().max(64)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/);

const releaseArtifactSchema = (maxArchiveBytes: number) => z.object({
  url: z.string().max(256),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive().max(maxArchiveBytes),
}).strict();

const GatewayReleaseVersionSchema = MatrixNodeVersionSchema.pipe(z.string().refine(
  (version) => version.split(/[.-]/).every((part) => !/^\d+$/.test(part) || BigInt(part) <= 0xffff_ffff_ffff_ffffn),
  { message: "Numeric gateway version components must fit in an unsigned 64-bit integer" },
));

const GatewayReleaseOfferSchema = z.object({
  version: GatewayReleaseVersionSchema,
  targets: z.partialRecord(z.enum(["linux-x64", "linux-arm64"]), releaseArtifactSchema(MATRIX_GATEWAY_RELEASE_MAX_ARCHIVE_BYTES)),
}).strict().refine(
  (offer) => Object.entries(offer.targets).every(
    ([target, artifact]) => artifact?.url === `gateway/${offer.version}/matrix-gateway-${target}.tar.gz`,
  ),
  { message: "Each gateway artifact url must be gateway/<version>/matrix-gateway-<target>.tar.gz" },
);

/**
 * `<channel>/manifest.json`. The optional gateway offer has its own version
 * and target map. Both offers are covered by the same release signature.
 */
export const MatrixNodeReleaseManifestSchema = z.object({
  version: MatrixNodeVersionSchema,
  channel: MatrixNodeReleaseChannelSchema,
  publishedAt: z.iso.datetime(),
  targets: z.partialRecord(MatrixNodeTargetSchema, releaseArtifactSchema(MATRIX_NODE_RELEASE_MAX_ARCHIVE_BYTES)),
  gateway: GatewayReleaseOfferSchema.optional(),
}).strict().refine(
  (manifest) => Object.entries(manifest.targets).every(
    ([target, artifact]) => artifact?.url === `${manifest.version}/matrix-node-${target}.tar.gz`,
  ),
  { message: "Each artifact url must be <version>/matrix-node-<target>.tar.gz" },
);
export type MatrixNodeReleaseManifest = z.infer<typeof MatrixNodeReleaseManifestSchema>;
