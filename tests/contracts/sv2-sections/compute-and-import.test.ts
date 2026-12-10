import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  ComputeNodeRemoveRequestSchema, ComputeNodeSchema, ComputeNodeUpdateRequestSchema, InstallCommandRequestSchema, PairingCodeSchema, PendingEnrollmentSchema, ReadinessSchema,
  fromNodeHost,
} from "@matrix-os/contracts/compute-nodes";
import {
  ApplyImportRequestSchema, ImportRunControlRequestSchema, ImportRunSchema, ScanResultSchema, WelcomeReportSchema,
} from "@matrix-os/contracts/setup-import";

const at = "2026-12-09T10:00:00.000Z";

const nodeFixture = {
  id: "n1", displayName: "old-thinkpad", os: "linux", osLabel: "Ubuntu 24.04", hardwareLabel: "Laptop", arch: "x86_64", footprint: "lightweight", transport: "tailscale",
  latencyMs: 22, profile: "standard", agentVersion: "0.4.0", updateAvailable: null, hasBrowser: false, keepAwakeOnAc: true, online: true, runningAgents: 0, reclaimableBytes: null,
  lastSeenAt: at,
  capacity: {
    memory: { totalBytes: 8e9, availableBytes: 6.2e9, swapUsedBytes: 0 }, pressure: { kind: "linux_psi", someAvg10: 0.4 }, pressureLevel: "ok",
    cpu: { cores: 4, load1m: 0.6 }, disk: { freeBytes: 142e9 }, power: { onAc: true, batteryPct: 88, lidInhibitActive: true }, maxConcurrentAgents: 3,
  },
  issues: [{ kind: "asleep", message: "Lid closed 14 m ago. 2 queued jobs held.", fixCommand: "matrix node power --keep-awake-ac on" }],
  revision: 2,
};

describe("compute-nodes contracts", () => {
  it("loads the public operations in plain Node and keeps enrollment human-only", async () => {
    const cwd = fileURLToPath(new URL("../../../packages/contracts/", import.meta.url));
    await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", `
      import assert from "node:assert/strict";
      import { BINDINGS, OPERATIONS, SCOPES } from "#public-api/domains/compute-nodes";
      import { EnrollmentDecisionRequestSchema, EnrollmentLookupRequestSchema } from "@matrix-os/contracts/compute-nodes";

      const approval = "computeNodes.approve";
      const lookup = "computeNodes.enrollments.lookup";
      const decide = "computeNodes.enrollments.decide";
      assert.equal(OPERATIONS[lookup].input, EnrollmentLookupRequestSchema);
      assert.equal(OPERATIONS[decide].input, EnrollmentDecisionRequestSchema);
      assert.equal(SCOPES[approval].humanOnly, true);
      for (const name of [lookup, decide]) {
        assert.equal(OPERATIONS[name].scope, approval);
        assert.deepEqual(BINDINGS[name].grantableTo, []);
      }
    `], { cwd, env: { PATH: process.env.PATH ?? "" }, timeout: 10_000 });
  });

  it("accepts only unambiguous 8-character pairing codes", () => {
    expect(PairingCodeSchema.safeParse("K7M4-P9Q2").success).toBe(true);
    // Fault: O/0 and I/1 lookalikes accepted, so a typed code approves the wrong machine.
    expect(PairingCodeSchema.safeParse("K7M0-P9Q2").success).toBe(false);
    expect(PairingCodeSchema.safeParse("k7m4-p9q2").success).toBe(false);
  });

  it("parses the approval card and the five readiness checks", () => {
    const pending = {
      userCode: "K7M4-P9Q2", hostname: "old-thinkpad", os: "linux", osLabel: "Ubuntu 24.04", arch: "x86_64", cpuCores: 4, ramBytes: 8e9, diskFreeBytes: 1e11, uid: 1000,
      transport: "tailscale", reachAddress: "100.88.14.9", fingerprint: "SHA256:abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG", handshakeVerified: true, ipPrefix: "203.0.113.0/24", status: "pending", expiresAt: at,
    };
    expect(PendingEnrollmentSchema.safeParse(pending).success).toBe(true);
    // Fault: a root node is offered for approval (matrix-node runs as the invoking user only).
    expect(PendingEnrollmentSchema.safeParse({ ...pending, uid: 0 }).success).toBe(false);
    const checks = ["transport", "identity", "engine", "capacity", "power"].map((id) => ({ id, label: id, state: "ok", detail: null }));
    expect(ReadinessSchema.safeParse({ nodeId: "n1", checks }).success).toBe(true);
    expect(ReadinessSchema.safeParse({ nodeId: "n1", checks: checks.slice(0, 4) }).success).toBe(false);
  });

  it("parses a node with capacity and fix cards, and requires the typed name to remove", () => {
    expect(ComputeNodeSchema.safeParse(nodeFixture).success).toBe(true);
    expect(ComputeNodeSchema.safeParse({ ...nodeFixture, issues: Array.from({ length: 9 }, () => nodeFixture.issues[0]) }).success).toBe(false);
    expect(ComputeNodeRemoveRequestSchema.safeParse({ nodeId: "n1", confirmName: "", baseRevision: 2 }).success).toBe(false);
    expect(InstallCommandRequestSchema.safeParse({ os: "linux", footprint: "lightweight", transport: "desktop_link", browserSidecar: false, keepAwake: true }).success).toBe(false);
  });

  it("refuses control characters in a rename and only asks for an update explicitly", () => {
    expect(ComputeNodeUpdateRequestSchema.safeParse({ nodeId: "n1", displayName: "build\u0007", baseRevision: 1 }).success).toBe(false);
    expect(ComputeNodeUpdateRequestSchema.safeParse({ nodeId: "n1", requestUpdate: false, baseRevision: 1 }).success).toBe(false);
    expect(ComputeNodeUpdateRequestSchema.safeParse({ nodeId: "n1", requestUpdate: true, baseRevision: 1 }).success).toBe(true);
  });

  it("maps the matrix-node host report onto the owner-facing OS", () => {
    expect(fromNodeHost({ os: "linux", arch: "x86_64", wsl: true })).toBe("windows_wsl");
    expect(fromNodeHost({ os: "linux", arch: "armv7", wsl: false })).toBe("raspberry_pi");
    expect(fromNodeHost({ os: "macos", arch: "arm64", wsl: false })).toBe("macos");
    expect(fromNodeHost({ os: "linux", arch: "arm64", wsl: false })).toBe("linux");
  });
});

describe("setup-import contracts", () => {
  it("parses a scan and refuses sources outside the twelve supported tools", () => {
    const tool = { source: "claude-code", label: "Claude Code", found: true, counts: { sessions: 1240, skills: 14, mcps: 4, livePanes: 0 }, highlights: ["1,240 sessions"], paths: ["~/.claude/projects"] };
    expect(ScanResultSchema.safeParse({ computerId: "c", computerName: "This Mac", tools: [tool], scannedAt: at }).success).toBe(true);
    expect(ScanResultSchema.safeParse({ computerId: "c", computerName: "This Mac", tools: [{ ...tool, source: "vim" }], scannedAt: at }).success).toBe(false);
  });

  // Fault: Keychain keys moved into the Vault without the owner opting in.
  it("requires an explicit Vault hand-off choice and revision on apply", () => {
    expect(ApplyImportRequestSchema.safeParse({ runId: "r1", choices: { i1: "keep_both" }, baseRevision: 0 }).success).toBe(false);
    expect(ApplyImportRequestSchema.safeParse({ runId: "r1", choices: { i1: "merge" }, vaultHandoff: false, baseRevision: 0 }).success).toBe(false);
    expect(ApplyImportRequestSchema.safeParse({ runId: "r1", choices: {}, vaultHandoff: false, baseRevision: 0 }).success).toBe(true);
    expect(ImportRunControlRequestSchema.safeParse({ runId: "r1", action: "delete", baseRevision: 0 }).success).toBe(false);
  });

  it("parses runs and every Welcome Report state", () => {
    const item = { id: "i1", source: "cursor", kind: "transcript_batch", label: "History archive", count: 312, summary: "312 transcripts", conflict: false, secretsStripped: 0, rejected: null, status: "failed", error: "2 corrupt lines", needsVault: 0, progress: null };
    const run = {
      id: "r1", computerId: "c", status: "partial", sources: ["cursor"], items: [item], counts: { imported: 0, skipped: 0, failed: 1, total: 1 }, progress: { done: 0, total: 312 },
      checkpointAt: null, historyBytes: 0, recentDays: 30, corruptLines: 2, pausedReason: null, insights: "queued", keychainKeys: 0, revision: 1, createdAt: at,
    };
    expect(ImportRunSchema.safeParse(run).success).toBe(true);
    expect(WelcomeReportSchema.safeParse({ status: "unavailable", reason: "not_enough_sessions" }).success).toBe(true);
    const finding = { tag: "strong", title: "Parallel multi-harness", detail: "2.4 parallel sessions." };
    const ready = {
      status: "ready", sessions: 1, activeHours: 1, peakDays: null, parallelism: null, estimatedApiValueMinor: null, cacheHitPct: null, harnesses: [], topSkills: [],
      imported: { skills: 0, projects: 0, livePanes: 0, keysNeeded: 0 }, findings: [finding], academySeeded: true,
    };
    expect(WelcomeReportSchema.safeParse(ready).success).toBe(true);
    expect(WelcomeReportSchema.safeParse({ ...ready, findings: [finding, finding, finding, finding] }).success).toBe(false);
  });
});
