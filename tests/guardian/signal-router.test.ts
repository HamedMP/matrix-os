import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiagnoseResult } from "../../packages/guardian/src/agent/diagnose.js";
import { createCaseStore } from "../../packages/guardian/src/case-store.js";
import { handleTriage, type CaseDeps } from "../../packages/guardian/src/cases.js";
import { createGuardianStore } from "../../packages/guardian/src/db.js";
import { createFleetTracker } from "../../packages/guardian/src/fleet.js";
import { createPubsubRoutes, type OidcClaims } from "../../packages/guardian/src/ingest/pubsub-route.js";
import { createTriageQueue, type TriageQueue } from "../../packages/guardian/src/queue.js";
import { createSignalRouter } from "../../packages/guardian/src/signal-router.js";
import { createSignalBuffer, type GuardianSignal } from "../../packages/guardian/src/signals.js";
import { createPgliteGuardianDb, type GuardianTestDb } from "./store-fixture.js";

// End to end through the wiring main.ts uses: Pub/Sub push -> signal router ->
// buffer, triage queue (real) and detector -> case handling on a real store.

const USER = "user_2abcDEF123";
const AUDIENCE = "https://guardian.example/ingest/pubsub";
const SA = "logsink@project.iam.gserviceaccount.com";
const NOW = new Date("2026-12-03T10:15:00.000Z");

const verify = async (token: string, audience: string): Promise<OidcClaims> => {
  if (token !== "good-token" || audience !== AUDIENCE) throw new Error("invalid token");
  return { email: SA, email_verified: true };
};

function envelope(entry: unknown): string {
  return JSON.stringify({ message: { data: Buffer.from(JSON.stringify(entry)).toString("base64"), messageId: "1" } });
}

const phaseEntry = {
  insertId: "phase1",
  timestamp: "2026-12-03T10:00:00.000Z",
  severity: "INFO",
  jsonPayload: { severity: "INFO", event: "journey.phase", clerkUserId: USER, phase: "provisioning", handle: "alice" },
};

const warningEntry = {
  insertId: "warn1",
  timestamp: "2026-12-03T10:05:00.000Z",
  severity: "WARNING",
  jsonPayload: { severity: "WARNING", event: "provision.slow", clerkUserId: USER, phase: "provisioning", handle: "alice" },
};

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

describe("signal routing (main.ts wiring)", () => {
  let fixture: GuardianTestDb;
  let queue: TriageQueue;
  let diagnose: ReturnType<typeof vi.fn<CaseDeps["diagnose"]>>;
  let slackPost: ReturnType<typeof vi.fn>;
  let sendMessage: ReturnType<typeof vi.fn>;
  let detectorOnSignal: ReturnType<typeof vi.fn<(signal: GuardianSignal) => void>>;
  let app: ReturnType<typeof createPubsubRoutes>;

  beforeEach(async () => {
    fixture = await createPgliteGuardianDb();
    diagnose = vi.fn(async (): Promise<DiagnoseResult> => ({
      diagnosis: "slow boot", confidence: 0.2, userMessage: null, memoryUpdate: "", costUsd: 0.01, sessionId: null, resumeCount: 0,
    }));
    slackPost = vi.fn(async () => "1700000000.000100");
    sendMessage = vi.fn(async () => "delivered");
    detectorOnSignal = vi.fn();
    const deps: CaseDeps = {
      store: createGuardianStore(fixture.db),
      cases: createCaseStore(fixture.db),
      fleet: createFleetTracker(fixture.db),
      diagnose,
      platform: { sendMessage },
      slack: { post: slackPost },
      config: { autosendPreVps: true, autosendVps: true, dailyBudgetUsd: 20, maxRunUsd: 0.5 },
      now: () => NOW,
    };
    const buffer = createSignalBuffer();
    queue = createTriageQueue({ recentSignals: id => buffer.getRecentSignals(id), handler: item => handleTriage(item, deps) });
    const onSignal = createSignalRouter({ buffer, triage: queue, detector: () => ({ onSignal: detectorOnSignal }) });
    app = createPubsubRoutes({ audience: AUDIENCE, serviceAccountEmail: SA, verifyIdToken: verify, onSignal });
  });
  afterEach(async () => {
    await queue.stop();
    await fixture.destroy();
  });

  async function push(entry: unknown): Promise<number> {
    const response = await app.request("/ingest/pubsub", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer good-token" },
      body: envelope(entry),
    });
    for (let i = 0; i < 20; i += 1) await flush();
    return response.status;
  }
  const caseCount = async () => (await fixture.db.selectFrom("guardian_cases").select("id").execute()).length;
  const spendRows = async () => fixture.db.selectFrom("guardian_spend").selectAll().execute();

  it("a healthy journey.phase INFO entry creates no case, spends nothing and only re-checks the detector", async () => {
    expect(await push(phaseEntry)).toBe(200);
    expect(await caseCount()).toBe(0);
    expect(await spendRows()).toEqual([]);
    expect(diagnose).not.toHaveBeenCalled();
    expect(slackPost).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(detectorOnSignal).toHaveBeenCalledTimes(1);
    expect(detectorOnSignal.mock.calls[0]![0]).toMatchObject({ severity: "info", errorClass: "journey.phase" });
  });

  it("a provisioning_failed journey.phase entry with no WARNING/ERROR log opens exactly one case", async () => {
    const failedEntry = {
      ...phaseEntry,
      insertId: "phase2",
      timestamp: "2026-12-03T10:10:00.000Z",
      jsonPayload: { ...phaseEntry.jsonPayload, from: "provisioning", to: "provisioning_failed", phase: "provisioning_failed" },
    };
    expect(await push(phaseEntry)).toBe(200);
    expect(await push(failedEntry)).toBe(200);
    expect(await caseCount()).toBe(1);
    expect(diagnose).toHaveBeenCalledTimes(1);
    expect(diagnose.mock.calls[0]![0].signals.map(signal => signal.errorClass)).toEqual(["journey.phase", "journey:provisioning_failed"]);
  });

  it("the Guardian's own failure logs never come back as cases", async () => {
    const own = { ...warningEntry, severity: "ERROR", jsonPayload: { ...warningEntry.jsonPayload, event: "guardian.route_failed" } };
    expect(await push(own)).toBe(200);
    const ownJourney = { ...own, jsonPayload: { ...own.jsonPayload, event: "journey.guardian_mute_failed" } };
    expect(await push(ownJourney)).toBe(200);
    expect(await caseCount()).toBe(0);
    expect(diagnose).not.toHaveBeenCalled();
    expect(detectorOnSignal).not.toHaveBeenCalled();
  });

  it("a WARNING entry with a clerkUserId opens a case, reserves spend and diagnoses with the buffered context", async () => {
    expect(await push(phaseEntry)).toBe(200);
    expect(await push(warningEntry)).toBe(200);
    expect(await caseCount()).toBe(1);
    expect(diagnose).toHaveBeenCalledTimes(1);
    const input = diagnose.mock.calls[0]![0];
    expect(input.signals.map(signal => signal.errorClass)).toEqual(["journey.phase", "provision.slow"]);
    expect((await spendRows())).toHaveLength(1);
    expect(slackPost).toHaveBeenCalledTimes(1);
  });
});
