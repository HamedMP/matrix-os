import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COMPUTE_NODE_BODY_LIMITS,
  ComputeNodeAuthErrorSchema,
  ComputeNodeEnrollPollResponseSchema,
  ComputeNodeEnrollStartRequestSchema,
  ComputeNodeEnrollStartResponseSchema,
  ComputeNodeHeartbeatRequestSchema,
  ComputeNodeHeartbeatResponseSchema,
  ComputeNodeSignedHeadersSchema,
  MATRIX_NODE_RELEASE_SIGNING_DOMAIN,
  MatrixNodeReleaseManifestSchema,
  computeNodeSigningMessage,
} from "../../packages/contracts/src/compute-nodes/index.js";

// The same files the Rust node's tests produce and consume
// (crates/matrix-node/src/fixtures.rs). They are the shared source of truth
// for the wire format between `matrix-node` and the platform.
function fixture(name: string): any {
  return JSON.parse(readFileSync(new URL(`../../crates/matrix-node/tests/fixtures/${name}`, import.meta.url), "utf8"));
}

/** An Ed25519 public key object from the raw 32 bytes the node sends. */
function ed25519PublicKey(base64url: string) {
  const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
  return createPublicKey({ key: Buffer.concat([spkiPrefix, Buffer.from(base64url, "base64url")]), format: "der", type: "spki" });
}

describe("compute node enrollment contract", () => {
  it("accepts the start request the Rust node sends", () => {
    const request = fixture("enroll-start-request.json");
    expect(ComputeNodeEnrollStartRequestSchema.parse(request)).toEqual(request);
    expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThan(COMPUTE_NODE_BODY_LIMITS.enrollStart);
  });

  it("rejects a start request with anything unexpected in it", () => {
    const request = fixture("enroll-start-request.json");
    const invalid = [
      { ...request, publicKey: "short" },
      { ...request, footprint: "full" },
      { ...request, transport: "telnet" },
      { ...request, pairCode: "k7m4-p9q2" },
      { ...request, host: { ...request.host, hostname: "evil\u001b[2J" } },
      { ...request, host: { ...request.host, arch: "mips" } },
      { ...request, host: { ...request.host, ramBytes: -1 } },
      { ...request, host: { ...request.host, extra: true } },
      { ...request, ownerId: "user_someone_else" },
    ];
    for (const body of invalid) {
      expect(ComputeNodeEnrollStartRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it("produces start and poll replies the Rust node accepts", () => {
    // The Rust test `platform_replies_in_the_shared_fixtures_are_accepted`
    // parses these same files with the node's own validation.
    expect(ComputeNodeEnrollStartResponseSchema.safeParse(fixture("enroll-start-response.json")).success).toBe(true);
    const polls = fixture("enroll-poll-responses.json");
    expect(polls.map((poll: { status: string }) => poll.status)).toEqual(["pending", "slow_down", "expired", "denied", "ready", "ready"]);
    for (const poll of polls) {
      expect(ComputeNodeEnrollPollResponseSchema.safeParse(poll).success).toBe(true);
    }
  });

  it("never lets the device code or unprintable text into what the node shows", () => {
    const start = fixture("enroll-start-response.json");
    const invalid = [
      { ...start, qrUri: `https://app.matrix-os.com/connect?d=${start.deviceCode}` },
      { ...start, verificationUri: `https://app.matrix-os.com/${start.deviceCode}` },
      { ...start, qrUri: "javascript:alert(1)" },
      { ...start, qrUri: "https://app.matrix-os.com/connect?d=%64%47%68" },
      { ...start, qrUri: "https://app.matrix-os.com/\u001b]0;x" },
      { ...start, userCode: "K7M4P9Q2" },
      { ...start, expiresIn: 0 },
    ];
    for (const body of invalid) {
      expect(ComputeNodeEnrollStartResponseSchema.safeParse(body).success).toBe(false);
    }
    const ready = fixture("enroll-poll-responses.json")[4];
    for (const displayName of ["", " padded", "bell\u0007", "rtl‮", "x".repeat(65)]) {
      expect(ComputeNodeEnrollPollResponseSchema.safeParse({ ...ready, displayName }).success).toBe(false);
    }
    expect(ComputeNodeEnrollPollResponseSchema.safeParse({ ...ready, displayName: "Büro-Pi 3" }).success).toBe(true);
    expect(ComputeNodeEnrollPollResponseSchema.safeParse({ ...ready, token: "secret" }).success).toBe(false);
    // The network a node may join is an https address and nothing more.
    const offered = fixture("enroll-poll-responses.json")[5];
    expect(offered.tailscaleLoginServer).toBe("https://net.matrix-os.com");
    for (const tailscaleLoginServer of [
      "http://net.matrix-os.com",
      "https://net.matrix-os.com/path",
      "https://net.matrix-os.com --auth-key=x",
      "https://user@net.matrix-os.com",
      "net.matrix-os.com",
      "",
    ]) {
      expect(ComputeNodeEnrollPollResponseSchema.safeParse({ ...offered, tailscaleLoginServer }).success).toBe(false);
    }
    expect(ComputeNodeEnrollPollResponseSchema.safeParse({ ...offered, authKey: "hskey-auth-x" }).success).toBe(false);
  });
});

describe("compute node heartbeat contract", () => {
  it("accepts the heartbeat the Rust node sends and keeps every CJ-1 field", () => {
    const heartbeat = fixture("heartbeat-request.json");
    const parsed = ComputeNodeHeartbeatRequestSchema.parse(heartbeat);
    expect(parsed).toEqual(heartbeat);
    expect(Object.keys(parsed.capacity).sort()).toEqual([
      "agentFootprints", "cpu", "disk", "maxConcurrentAgents", "memory", "power", "pressure", "pressureState", "profile", "sampledAt",
    ]);
    expect(parsed.capacity.pressureState).toEqual({ level: "pressured", reasons: ["psi_full"] });
    expect(Buffer.byteLength(JSON.stringify(heartbeat))).toBeLessThan(COMPUTE_NODE_BODY_LIMITS.heartbeat);
  });

  it("accepts every pressure source and tolerates fields a newer node adds", () => {
    const heartbeat = fixture("heartbeat-request.json");
    const withPressure = (pressure: unknown) => ({ ...heartbeat, capacity: { ...heartbeat.capacity, pressure } });
    expect(ComputeNodeHeartbeatRequestSchema.safeParse(withPressure({ kind: "macos_level", macosLevel: "warn" })).success).toBe(true);
    expect(ComputeNodeHeartbeatRequestSchema.safeParse(withPressure({ kind: "unknown" })).success).toBe(true);
    expect(ComputeNodeHeartbeatRequestSchema.safeParse(withPressure({ kind: "linux_psi", someAvg10: 250, fullAvg10: 0 })).success).toBe(false);
    expect(ComputeNodeHeartbeatRequestSchema.safeParse(withPressure({ kind: "vibes" })).success).toBe(false);

    const newer = { ...heartbeat, herdrVersion: "0.1.23", capacity: { ...heartbeat.capacity, gpu: { count: 1 } } };
    const parsed = ComputeNodeHeartbeatRequestSchema.parse(newer);
    expect(parsed).toEqual(heartbeat);
  });

  it("bounds what a node can claim", () => {
    const heartbeat = fixture("heartbeat-request.json");
    const footprint = { nodeId: "n", rssBytes: 1 };
    const invalid = [
      { ...heartbeat, uptimeSec: -1 },
      { ...heartbeat, agentVersion: "0.1.0 <script>" },
      { ...heartbeat, capacity: { ...heartbeat.capacity, agentFootprints: Array.from({ length: 1025 }, () => footprint) } },
      { ...heartbeat, capacity: { ...heartbeat.capacity, agentFootprints: [{ nodeId: "bad id", rssBytes: 1 }] } },
      { ...heartbeat, capacity: { ...heartbeat.capacity, profile: "enormous" } },
      { ...heartbeat, capacity: { ...heartbeat.capacity, memory: { ...heartbeat.capacity.memory, totalBytes: 1.5 } } },
      { ...heartbeat, reach: { ...heartbeat.reach, user: "-oProxyCommand=x" } },
      { ...heartbeat, reach: { ...heartbeat.reach, tailscale: { online: true, ips: ["not-an-ip"] } } },
      { ...heartbeat, reach: { ...heartbeat.reach, ssh: { listening: true, hostKeys: [{ algorithm: "ssh-ed25519", fingerprint: "MD5:aa:bb" }] } } },
    ];
    for (const body of invalid) {
      expect(ComputeNodeHeartbeatRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it("accepts a node's description of its machine, and only a clean one", () => {
    const described = fixture("heartbeat-request-described.json");
    const parsed = ComputeNodeHeartbeatRequestSchema.parse(described);
    expect(parsed.osLabel).toBe("Ubuntu 24.04");
    expect(parsed.machineType).toBe("laptop");
    expect(parsed.engineVersion).toBe("0.1.23");
    const invalid = [
      { ...described, osLabel: "" },
      { ...described, osLabel: "Evil\u001b[2J" },
      { ...described, osLabel: " Ubuntu" },
      { ...described, osLabel: "x".repeat(49) },
      { ...described, machineType: "mainframe" },
      { ...described, engineVersion: "0.1.23 (dirty)" },
    ];
    for (const body of invalid) {
      expect(ComputeNodeHeartbeatRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it("produces the replies the Rust node understands", () => {
    // A node that holds a full-host grant reports exactly the issued slot.
    const beat = fixture("heartbeat-request.json");
    const host = { runtimeSlot: "owned-3fa91c07", hostEpoch: 3, state: "granted" };
    expect(ComputeNodeHeartbeatRequestSchema.parse({ ...beat, host }).host).toEqual(host);
    for (const runtimeSlot of ["owned-0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77", "owned-3FA91C07", "primary", ""]) {
      expect(ComputeNodeHeartbeatRequestSchema.safeParse({ ...beat, host: { ...host, runtimeSlot } }).success).toBe(false);
    }
    expect(ComputeNodeHeartbeatRequestSchema.safeParse({ ...beat, host: { ...host, state: "elected" } }).success).toBe(false);
    // A grant-only report has no connection epoch; an operational one must have it.
    expect(ComputeNodeHeartbeatRequestSchema.safeParse({ ...beat, host: { ...host, connectionEpoch: 2 } }).success).toBe(false);
    expect(ComputeNodeHeartbeatRequestSchema.safeParse({ ...beat, host: { ...host, state: "ready" } }).success).toBe(false);
    expect(ComputeNodeHeartbeatRequestSchema.safeParse({ ...beat, host: { ...host, state: "ready", connectionEpoch: 2 } }).success).toBe(true);
    expect(ComputeNodeHeartbeatRequestSchema.safeParse({ ...beat, host: { ...host, hostEpoch: 0 } }).success).toBe(false);
    const replies = fixture("heartbeat-responses.json");
    for (const ok of replies.ok) {
      expect(ComputeNodeHeartbeatResponseSchema.safeParse(ok).success).toBe(true);
    }
    for (const error of replies.errors) {
      expect(ComputeNodeAuthErrorSchema.safeParse(error).success).toBe(true);
    }
    expect(ComputeNodeAuthErrorSchema.safeParse({ error: "clock_skew" }).success).toBe(false);
  });
});

describe("compute node request signing", () => {
  const signed = fixture("signed-request.json");

  it("rebuilds the exact message the Rust node signed", () => {
    const message = computeNodeSigningMessage({
      ownerId: signed.ownerId,
      nodeId: signed.nodeId,
      revision: signed.revision,
      nonce: signed.nonce,
      timestampMs: signed.timestampMs,
      method: signed.method,
      path: signed.path,
      bodySha256: createHash("sha256").update(signed.body).digest("hex"),
    });
    expect(message).toBe(signed.message);
  });

  it("verifies the Rust signature with the node's public key, and nothing else", () => {
    const key = ed25519PublicKey(signed.publicKey);
    const signature = Buffer.from(signed.signature, "base64url");
    expect(verify(null, Buffer.from(signed.message), key, signature)).toBe(true);

    const input = {
      ownerId: signed.ownerId, nodeId: signed.nodeId, revision: signed.revision, nonce: signed.nonce,
      timestampMs: signed.timestampMs, method: signed.method, path: signed.path,
      bodySha256: createHash("sha256").update(signed.body).digest("hex"),
    };
    const tampered = [
      { ...input, ownerId: "user_2" },
      { ...input, revision: signed.revision + 1 },
      { ...input, timestampMs: signed.timestampMs + 1 },
      { ...input, method: "DELETE" as const },
      { ...input, path: "/api/compute-nodes/self" },
      { ...input, bodySha256: createHash("sha256").update(`${signed.body} `).digest("hex") },
    ];
    for (const changed of tampered) {
      expect(verify(null, Buffer.from(computeNodeSigningMessage(changed)), key, signature)).toBe(false);
    }
  });

  it("accepts the header values the node sends", () => {
    expect(ComputeNodeSignedHeadersSchema.safeParse({
      nodeId: signed.nodeId, timestampMs: signed.timestampMs, nonce: signed.nonce, signature: signed.signature,
    }).success).toBe(true);
    expect(ComputeNodeSignedHeadersSchema.safeParse({
      nodeId: signed.nodeId, timestampMs: signed.timestampMs, nonce: "short", signature: signed.signature,
    }).success).toBe(false);
  });
});

describe("matrix-node release manifest", () => {
  const release = fixture("release-manifest.json");

  it("describes a manifest the node accepts, signed the way the node verifies", () => {
    const manifest = MatrixNodeReleaseManifestSchema.parse(JSON.parse(release.manifest));
    expect(manifest.version).toBe("0.2.0");
    const message = Buffer.concat([Buffer.from(MATRIX_NODE_RELEASE_SIGNING_DOMAIN), Buffer.from(release.manifest)]);
    const key = ed25519PublicKey(release.publicKey);
    expect(verify(null, message, key, Buffer.from(release.signature, "base64"))).toBe(true);
    expect(verify(null, Buffer.from(release.manifest), key, Buffer.from(release.signature, "base64"))).toBe(false);
  });

  it("rejects manifests the node would refuse", () => {
    const manifest = JSON.parse(release.manifest);
    const target = "x86_64-unknown-linux-musl";
    const artifact = manifest.targets[target];
    const invalid = [
      { ...manifest, version: "latest" },
      { ...manifest, channel: "nightly" },
      { ...manifest, targets: { [target]: { ...artifact, url: "https://evil.example/matrix-node.tar.gz" } } },
      { ...manifest, targets: { [target]: { ...artifact, url: `0.1.0/matrix-node-${target}.tar.gz` } } },
      { ...manifest, targets: { [target]: { ...artifact, sha256: "ABC" } } },
      { ...manifest, targets: { [target]: { ...artifact, size: 0 } } },
      { ...manifest, targets: { [target]: { ...artifact, size: 64 * 1024 * 1024 + 1 } } },
      { ...manifest, targets: { "riscv64gc-unknown-linux-gnu": artifact } },
    ];
    for (const body of invalid) {
      expect(MatrixNodeReleaseManifestSchema.safeParse(body).success).toBe(false);
    }
  });
});

describe("matrix-node gateway offer", () => {
  const release = fixture("release-manifest-gateway.json");
  const manifest = JSON.parse(release.manifest);
  const gateway = manifest.gateway;
  const artifact = gateway.targets["linux-x64"];

  it("preserves both gateway targets under the existing release signature", () => {
    const key = ed25519PublicKey(release.publicKey);
    const signature = Buffer.from(release.signature, "base64");
    const message = (body: string) => Buffer.from(MATRIX_NODE_RELEASE_SIGNING_DOMAIN + body);
    expect(verify(null, message(release.manifest), key, signature)).toBe(true);
    const changed = release.manifest.replace(artifact.sha256, "0".repeat(64));
    expect(changed).not.toBe(release.manifest);
    expect(verify(null, message(changed), key, signature)).toBe(false);

    const parsed = MatrixNodeReleaseManifestSchema.parse(manifest);
    expect(parsed).toEqual(manifest);
    expect(parsed.gateway?.version).toBe("1.4.0");
    expect(parsed.gateway?.targets["linux-x64"]?.size).toBe(200 * 1024 * 1024);
    const oneTarget = { ...manifest, gateway: { ...gateway, targets: { "linux-x64": artifact } } };
    expect(MatrixNodeReleaseManifestSchema.parse(oneTarget)).toEqual(oneTarget);
  });

  it("rejects malformed or out-of-bounds gateway offers", () => {
    const forX64 = (patch: Record<string, unknown>) => ({
      ...gateway,
      targets: { "linux-x64": { ...artifact, ...patch } },
    });
    const oversizedVersion = "18446744073709551616.0.0";
    const invalid = [
      null,
      { ...gateway, version: "../1.4.0" },
      { ...gateway, targets: { "x86_64-unknown-linux-musl": artifact } },
      forX64({ url: "https://example.test/gateway.tar.gz" }),
      forX64({ url: "gateway/1.3.0/matrix-gateway-linux-x64.tar.gz" }),
      forX64({ url: "gateway/1.4.0/matrix-gateway-linux-arm64.tar.gz" }),
      forX64({ sha256: "A".repeat(64) }),
      forX64({ size: 0 }),
      forX64({ size: 200 * 1024 * 1024 + 1 }),
      { ...forX64({ url: `gateway/${oversizedVersion}/matrix-gateway-linux-x64.tar.gz` }), version: oversizedVersion },
      forX64({ entry: "gateway/local-entry.mjs" }),
    ];
    for (const offer of invalid) {
      expect(MatrixNodeReleaseManifestSchema.safeParse({ ...manifest, gateway: offer }).success).toBe(false);
    }
  });
});
