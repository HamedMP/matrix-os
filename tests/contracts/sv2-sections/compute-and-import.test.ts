import { describe, expect, it } from "vitest";
import {
  ComputeNodeRemoveRequestSchema, ComputeNodeSchema, InstallCommandRequestSchema, PairingCodeSchema, PendingEnrollmentSchema, ReadinessSchema,
} from "@matrix-os/contracts/compute-nodes";
import { ApplyImportRequestSchema, ImportRunSchema, ScanResultSchema, WelcomeReportSchema } from "@matrix-os/contracts/setup-import";

const at = "2026-12-09T10:00:00.000Z";

describe("compute-nodes contracts", () => {
  it("accepts only unambiguous 8-character pairing codes", () => {
    expect(PairingCodeSchema.safeParse("K7M4-P9Q2").success).toBe(true);
    // Fault: O/0 and I/1 lookalikes accepted, so a typed code approves the wrong machine.
    expect(PairingCodeSchema.safeParse("K7M0-P9Q2").success).toBe(false);
    expect(PairingCodeSchema.safeParse("k7m4-p9q2").success).toBe(false);
  });

  it("parses the approval card and the five readiness checks", () => {
    const pending = { userCode: "K7M4-P9Q2", hostname: "old-thinkpad", os: "linux", arch: "x86_64", ramBytes: 8e9, diskFreeBytes: 1e11, uid: 1000, transport: "tailscale", fingerprint: "SHA256:abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG", ipPrefix: "203.0.113.0/24", status: "pending", expiresAt: at };
    expect(PendingEnrollmentSchema.safeParse(pending).success).toBe(true);
    expect(PendingEnrollmentSchema.safeParse({ ...pending, uid: 0 }).success).toBe(false);
    const checks = ["transport", "identity", "engine", "capacity", "power"].map((id) => ({ id, label: id, state: "ok", detail: null }));
    expect(ReadinessSchema.safeParse({ nodeId: "n1", checks }).success).toBe(true);
    expect(ReadinessSchema.safeParse({ nodeId: "n1", checks: checks.slice(0, 4) }).success).toBe(false);
  });

  it("parses a node with a fix card and requires the typed name to remove", () => {
    const node = { id: "n1", displayName: "old-thinkpad", os: "linux", arch: "x86_64", footprint: "lightweight", transport: "ssh", profile: "low_ram", agentVersion: "0.1.0", hasBrowser: false, online: false, lastSeenAt: at, capacity: null, issue: { kind: "asleep", message: "old-thinkpad went to sleep 14 min ago.", fixCommand: "matrix node power --keep-awake-ac on" }, revision: 2 };
    expect(ComputeNodeSchema.safeParse(node).success).toBe(true);
    expect(ComputeNodeRemoveRequestSchema.safeParse({ nodeId: "n1", confirmName: "", baseRevision: 2 }).success).toBe(false);
    expect(InstallCommandRequestSchema.safeParse({ os: "linux", footprint: "lightweight", transport: "desktop_link", browserSidecar: false, keepAwake: true }).success).toBe(false);
  });
});

describe("setup-import contracts", () => {
  it("parses a scan and refuses sources outside the twelve supported tools", () => {
    const tool = { source: "claude-code", label: "Claude Code", found: true, counts: { sessions: 1240, skills: 14, mcps: 4, livePanes: 0 }, paths: ["~/.claude/projects"] };
    expect(ScanResultSchema.safeParse({ computerId: "c", computerName: "This Mac", tools: [tool], scannedAt: at }).success).toBe(true);
    expect(ScanResultSchema.safeParse({ computerId: "c", computerName: "This Mac", tools: [{ ...tool, source: "vim" }], scannedAt: at }).success).toBe(false);
  });

  // Fault: Keychain keys moved into the Vault without the owner opting in.
  it("requires an explicit Vault hand-off choice and revision on apply", () => {
    expect(ApplyImportRequestSchema.safeParse({ runId: "r1", choices: { i1: "keep_both" }, baseRevision: 0 }).success).toBe(false);
    expect(ApplyImportRequestSchema.safeParse({ runId: "r1", choices: { i1: "merge" }, vaultHandoff: false, baseRevision: 0 }).success).toBe(false);
    expect(ApplyImportRequestSchema.safeParse({ runId: "r1", choices: {}, vaultHandoff: false, baseRevision: 0 }).success).toBe(true);
  });

  it("parses runs and every Welcome Report state", () => {
    const run = { id: "r1", computerId: "c", status: "partial", sources: ["cursor"], items: [{ id: "i1", source: "cursor", kind: "transcript_batch", label: "312 transcripts", conflict: false, secretsStripped: 0, rejected: null, status: "failed", error: "2 corrupt lines" }], counts: { imported: 0, skipped: 0, failed: 1, total: 1 }, pausedReason: null, keychainKeys: 0, revision: 1, createdAt: at };
    expect(ImportRunSchema.safeParse(run).success).toBe(true);
    expect(WelcomeReportSchema.safeParse({ status: "unavailable", reason: "not_enough_sessions" }).success).toBe(true);
    expect(WelcomeReportSchema.safeParse({ status: "ready", sessions: 1, activeHours: 1, estimatedApiValueMinor: null, cacheHitPct: null, harnesses: [], findings: ["a", "b", "c", "d"], academySeeded: true }).success).toBe(false);
  });
});
