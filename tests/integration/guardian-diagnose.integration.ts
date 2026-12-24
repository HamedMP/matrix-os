import { describe, expect, it } from "vitest";
import { diagnose } from "../../packages/guardian/src/agent/diagnose.js";
import { wrapUntrusted } from "../../packages/guardian/src/agent/prompt.js";
import type { GuardianToolHandlers } from "../../packages/guardian/src/agent/tools.js";
import type { GuardianSignal } from "../../packages/guardian/src/signals.js";

// Real Agent SDK run on haiku (knownClass) against a canned stalled
// provisioning case. Tools are stubbed; only the model call is live.
// Runs only when ANTHROPIC_API_KEY is set.

const apiKey = process.env.ANTHROPIC_API_KEY;

const user = {
  clerkUserId: "user_IntegrationFixture1",
  handle: "fixture-user",
  journey: { phase: "provisioning" },
  phaseEnteredAt: "2026-12-03T10:00:00.000Z",
  stalledSince: "2026-12-03T10:20:00.000Z",
  muted: false,
  messagesToday: 0,
  firstChatOkAt: null,
  windowEndsAt: "2026-12-10T10:00:00.000Z",
};

const signals: GuardianSignal[] = [{
  source: "stall", trust: "server", clerkUserId: user.clerkUserId, handle: user.handle,
  errorClass: "stall:provisioning", severity: "warning", phase: "provisioning", at: "2026-12-03T10:20:00.000Z", evidence: [],
}, {
  source: "cloudrun", trust: "server", clerkUserId: user.clerkUserId, handle: user.handle,
  errorClass: "provision_failed:vps_boot_timeout", severity: "error", phase: "provisioning", at: "2026-12-03T10:15:00.000Z",
  evidence: [{ kind: "cloud_log", ref: "projects/x/logs/run.googleapis.com%2Fstderr" }],
}];

const tools: GuardianToolHandlers = {
  journeySnapshot: async () => wrapUntrusted("journey_snapshot", [{ ...user, phase: "provisioning" }]),
  posthogEvents: async () => "unavailable",
  cloudLogs: async () => wrapUntrusted("cloud_logs", [
    { timestamp: "2026-12-03T10:15:00Z", severity: "ERROR", event: "provision_failed", errorName: "TimeoutError", errorCode: "vps_boot_timeout", message: "VPS did not report ready within 900s" },
    { timestamp: "2026-12-03T10:00:05Z", severity: "INFO", event: "provision_started", message: "creating machine" },
  ]),
  lokiLogs: async () => "unavailable",
};

describe.skipIf(!apiKey)("guardian diagnose (haiku, live)", () => {
  it("diagnoses a stalled provisioning fixture", async () => {
    const result = await diagnose(
      { user, signals, memory: { notes: "", sessionId: null, resumeCount: 0 }, knownClass: true },
      { tools, apiKey, cwd: process.cwd() },
    );
    expect(result.diagnosis).not.toBe("unavailable");
    expect(result.confidence).toBeGreaterThanOrEqual(0);
    expect(result.confidence).toBeLessThanOrEqual(1);
    expect(result.diagnosis.toLowerCase()).toMatch(/provision|boot|vps|computer|machine|timeout|start/);
    if (result.userMessage !== null) expect(result.userMessage.length).toBeLessThanOrEqual(600);
    expect(result.costUsd).toBeGreaterThan(0);
    expect(result.sessionId).toEqual(expect.any(String));
  }, 90_000);
});
