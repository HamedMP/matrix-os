import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGuardianApp } from "../../packages/guardian/src/app.js";
import { createPubsubRoutes, type OidcClaims } from "../../packages/guardian/src/ingest/pubsub-route.js";
import { createPosthogRoutes } from "../../packages/guardian/src/ingest/posthog-route.js";
import { startIncidentPoller, type IncidentSource } from "../../packages/guardian/src/ingest/incident-poller.js";
import { createTriageQueue } from "../../packages/guardian/src/queue.js";
import { createSignalBuffer, hasServerSignal, isTriageSignal, sanitizeErrorClass, type GuardianSignal } from "../../packages/guardian/src/signals.js";
import type { GuardianIncidentRecord } from "@matrix-os/contracts/onboarding-guardian";

const USER = "user_2abcDEF123";
const SECRET = "posthog-webhook-secret";
const AUDIENCE = "https://guardian.example/ingest/pubsub";
const SA = "logsink@project.iam.gserviceaccount.com";

function collector() {
  const signals: GuardianSignal[] = [];
  return { signals, onSignal: (signal: GuardianSignal) => { signals.push(signal); } };
}

// ---- Pub/Sub ----

function pubsubApp(verify: (token: string, audience: string) => Promise<OidcClaims>, serviceAccountEmail = SA) {
  const sink = collector();
  const app = createPubsubRoutes({ audience: AUDIENCE, serviceAccountEmail, verifyIdToken: verify, onSignal: sink.onSignal });
  return { app, ...sink };
}

const goodClaims = async (token: string, audience: string): Promise<OidcClaims> => {
  if (token !== "good-token" || audience !== AUDIENCE) throw new Error("invalid token");
  return { email: SA, email_verified: true };
};

function envelope(entry: unknown): string {
  return JSON.stringify({
    message: { data: Buffer.from(JSON.stringify(entry)).toString("base64"), messageId: "1", publishTime: "2026-12-03T10:00:00.000Z" },
    subscription: "projects/p/subscriptions/guardian",
  });
}

function pushPubsub(app: ReturnType<typeof pubsubApp>["app"], body: string, token = "good-token") {
  return app.request("/ingest/pubsub", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body,
  });
}

const logEntry = {
  insertId: "abc123XYZ",
  timestamp: "2026-12-03T10:00:00.000Z",
  severity: "ERROR",
  jsonPayload: {
    severity: "ERROR", event: "provision.failed", clerkUserId: USER, handle: "alice",
    requestId: "req_1", phase: "provisioning", errorName: "CustomerVpsError", errorCode: "QUOTA_EXCEEDED",
  },
};

describe("POST /ingest/pubsub", () => {
  it("rejects a missing or invalid OIDC token with 401", async () => {
    const { app, signals } = pubsubApp(goodClaims);
    expect((await pushPubsub(app, envelope(logEntry), "")).status).toBe(401);
    expect((await pushPubsub(app, envelope(logEntry), "forged")).status).toBe(401);
    expect(signals).toEqual([]);
  });

  it("refuses to start without a pinned push service account", () => {
    expect(() => createPubsubRoutes({ audience: AUDIENCE, serviceAccountEmail: "", verifyIdToken: goodClaims, onSignal: () => undefined }))
      .toThrow(/service account/);
  });

  it("rejects tokens with an unverified or unexpected service account email", async () => {
    const unverified = pubsubApp(async () => ({ email: SA, email_verified: false }), SA);
    expect((await pushPubsub(unverified.app, envelope(logEntry))).status).toBe(401);
    const otherAccount = pubsubApp(async () => ({ email: "evil@x.iam.gserviceaccount.com", email_verified: true }), SA);
    expect((await pushPubsub(otherAccount.app, envelope(logEntry))).status).toBe(401);
  });

  it("maps a Cloud Run log entry to a signal", async () => {
    const { app, signals } = pubsubApp(goodClaims, SA);
    const response = await pushPubsub(app, envelope(logEntry));
    expect(response.status).toBe(200);
    expect(signals).toEqual([{
      source: "cloudrun",
      trust: "server",
      clerkUserId: USER,
      handle: "alice",
      errorClass: "provision.failed:quota_exceeded",
      severity: "error",
      phase: "provisioning",
      at: "2026-12-03T10:00:00.000Z",
      evidence: [{ kind: "cloudrun_log", ref: "abc123XYZ" }, { kind: "request", ref: "req_1" }],
    }]);
  });

  it.each([
    ["EMERGENCY", "error"], ["ALERT", "error"], ["CRITICAL", "error"], ["ERROR", "error"],
    ["WARNING", "warning"], ["NOTICE", "info"], ["INFO", "info"], ["DEBUG", "info"], ["DEFAULT", "info"],
    [undefined, "info"], ["bogus", "info"],
  ])("maps Cloud Run severity %s to signal severity %s", async (severity, expected) => {
    const { app, signals } = pubsubApp(goodClaims, SA);
    const entry = { ...logEntry, severity, jsonPayload: { ...logEntry.jsonPayload, severity: undefined } };
    expect((await pushPubsub(app, envelope(entry))).status).toBe(200);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.severity).toBe(expected);
  });

  it("maps a healthy journey.phase INFO entry to an info signal that cannot start triage", async () => {
    const { app, signals } = pubsubApp(goodClaims, SA);
    const entry = {
      insertId: "phase1", timestamp: "2026-12-03T10:00:00.000Z", severity: "INFO",
      jsonPayload: { severity: "INFO", event: "journey.phase", clerkUserId: USER, phase: "provisioning" },
    };
    expect((await pushPubsub(app, envelope(entry))).status).toBe(200);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ severity: "info", trust: "server", errorClass: "journey.phase" });
    expect(isTriageSignal(signals[0]!)).toBe(false);
  });

  it("maps a journey.phase INFO entry that reaches provisioning_failed to a triage-eligible warning", async () => {
    // Some provisioning failure paths log no owner-attributed WARNING/ERROR; this phase event is the only signal.
    const { app, signals } = pubsubApp(goodClaims, SA);
    const entry = {
      insertId: "phase2", timestamp: "2026-12-03T10:00:00.000Z", severity: "INFO",
      jsonPayload: { severity: "INFO", event: "journey.phase", clerkUserId: USER, from: "provisioning", to: "provisioning_failed", phase: "provisioning_failed" },
    };
    expect((await pushPubsub(app, envelope(entry))).status).toBe(200);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      severity: "warning", trust: "server", errorClass: "journey:provisioning_failed", phase: "provisioning_failed",
    });
    expect(isTriageSignal(signals[0]!)).toBe(true);
  });

  it("keeps a journey.phase INFO entry that reaches ready as context only", async () => {
    const { app, signals } = pubsubApp(goodClaims, SA);
    const entry = {
      insertId: "phase3", timestamp: "2026-12-03T10:00:00.000Z", severity: "INFO",
      jsonPayload: { severity: "INFO", event: "journey.phase", clerkUserId: USER, from: "provisioning", to: "ready", phase: "ready" },
    };
    expect((await pushPubsub(app, envelope(entry))).status).toBe(200);
    expect(signals[0]).toMatchObject({ severity: "info", errorClass: "journey.phase" });
    expect(isTriageSignal(signals[0]!)).toBe(false);
  });

  it.each(["guardian.route_failed", "guardian.vps_delivery_failed", "journey.guardian_mute_failed", "journey.guardian_milestone_failed"])(
    "drops the Guardian's own failure log %s instead of opening a case from it",
    async (event) => {
      const { app, signals } = pubsubApp(goodClaims, SA);
      const entry = { ...logEntry, jsonPayload: { ...logEntry.jsonPayload, event } };
      expect((await pushPubsub(app, envelope(entry))).status).toBe(200);
      expect(signals).toEqual([]);
    },
  );

  it("drops entries without a valid clerkUserId but acknowledges them", async () => {
    const { app, signals } = pubsubApp(goodClaims);
    const noUser = { ...logEntry, jsonPayload: { ...logEntry.jsonPayload, clerkUserId: undefined } };
    expect((await pushPubsub(app, envelope(noUser))).status).toBe(200);
    const badUser = { ...logEntry, jsonPayload: { ...logEntry.jsonPayload, clerkUserId: "../etc/passwd" } };
    expect((await pushPubsub(app, envelope(badUser))).status).toBe(200);
    expect((await pushPubsub(app, envelope({ textPayload: "hello" }))).status).toBe(200);
    expect(signals).toEqual([]);
  });

  it("drops unsafe optional fields instead of forwarding them", async () => {
    const { app, signals } = pubsubApp(goodClaims);
    const entry = {
      insertId: "bad id with spaces",
      timestamp: "not-a-date",
      jsonPayload: { event: "Some Event!!", clerkUserId: USER, handle: "BAD_HANDLE", phase: "nope", requestId: "x".repeat(300) },
    };
    expect((await pushPubsub(app, envelope(entry))).status).toBe(200);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ errorClass: "some_event__", evidence: [] });
    expect(signals[0]!.handle).toBeUndefined();
    expect(signals[0]!.phase).toBeUndefined();
    expect(Number.isNaN(Date.parse(signals[0]!.at))).toBe(false);
  });

  it("answers 400 for malformed envelopes", async () => {
    const { app } = pubsubApp(goodClaims);
    expect((await pushPubsub(app, "{not json")).status).toBe(400);
    expect((await pushPubsub(app, JSON.stringify({ message: {} }))).status).toBe(400);
    const notJson = JSON.stringify({ message: { data: Buffer.from("plain text").toString("base64") } });
    expect((await pushPubsub(app, notJson)).status).toBe(400);
  });

  it("accepts a ~100 KB log entry (base64 inside the envelope) and caps the body at 256 KiB", async () => {
    // Fault: WARNING/ERROR entries with stack traces 413 -> 5 retries -> DLQ.
    const { app, signals } = pubsubApp(goodClaims);
    const big = { ...logEntry, jsonPayload: { ...logEntry.jsonPayload, stack: "x".repeat(100 * 1024) } };
    const body = envelope(big);
    expect(body.length).toBeGreaterThan(130 * 1024);
    expect((await pushPubsub(app, body)).status).toBe(200);
    expect(signals).toHaveLength(1);
    const response = await pushPubsub(app, JSON.stringify({ message: { data: "A".repeat(257 * 1024) } }));
    expect(response.status).toBe(413);
  });

  it("returns generic error bodies", async () => {
    const { app } = pubsubApp(async () => { throw new Error("jwt expired at 123 for audience secret"); });
    const response = await pushPubsub(app, envelope(logEntry));
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });
});

// ---- PostHog ----

function posthogApp() {
  const sink = collector();
  const app = createPosthogRoutes({ secret: SECRET, appHost: "eu.posthog.com", onSignal: sink.onSignal });
  return { app, ...sink };
}

function sign(body: string, secret = SECRET): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

function pushPosthog(app: ReturnType<typeof posthogApp>["app"], body: string, signature: string | null = sign(body)) {
  return app.request("/ingest/posthog", {
    method: "POST",
    headers: { "content-type": "application/json", ...(signature === null ? {} : { "x-posthog-signature": signature }) },
    body,
  });
}

function posthogBody(event: string, properties: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    event: { uuid: "0190-uuid", event, distinct_id: USER, timestamp: "2026-12-03T11:00:00.000Z", properties },
    person: { url: "https://eu.posthog.com/project/1/person/user_2abcDEF123" },
    replayUrl: "https://eu.posthog.com/project/1/replay/sess-1",
    ...extra,
  });
}

describe("POST /ingest/posthog", () => {
  it("rejects a missing or bad signature with 401", async () => {
    const { app, signals } = posthogApp();
    const body = posthogBody("$exception");
    expect((await pushPosthog(app, body, null)).status).toBe(401);
    expect((await pushPosthog(app, body, sign(body, "wrong"))).status).toBe(401);
    expect((await pushPosthog(app, body, "abc")).status).toBe(401);
    expect(signals).toEqual([]);
  });

  it("maps a signed $exception to a signal with person and replay evidence", async () => {
    const { app, signals } = posthogApp();
    const response = await pushPosthog(app, posthogBody("$exception", { $exception_type: "TypeError", phase: "first_run" }));
    expect(response.status).toBe(200);
    expect(signals).toEqual([{
      source: "posthog",
      trust: "client",
      clerkUserId: USER,
      errorClass: "exception:typeerror",
      severity: "error",
      phase: "first_run",
      at: "2026-12-03T11:00:00.000Z",
      evidence: [
        { kind: "posthog_person", ref: "https://eu.posthog.com/project/1/person/user_2abcDEF123" },
        { kind: "posthog_replay", ref: "https://eu.posthog.com/project/1/replay/sess-1" },
      ],
    }]);
  });

  it("maps onboarding, provisioning and journey events and ignores others", async () => {
    const { app, signals } = posthogApp();
    await pushPosthog(app, posthogBody("onboarding_failed", { errorCode: "card_declined" }));
    await pushPosthog(app, posthogBody("matrix_vps_provision_failed"));
    await pushPosthog(app, posthogBody("journey.phase_changed", { phase: "provisioning" }));
    expect((await pushPosthog(app, posthogBody("$pageview"))).status).toBe(200);
    expect(signals.map(signal => signal.errorClass)).toEqual([
      "onboarding_failed:card_declined", "matrix_vps_provision_failed", "journey.phase_changed",
    ]);
  });

  it("drops evidence URLs that are not https on the PostHog host", async () => {
    const { app, signals } = posthogApp();
    await pushPosthog(app, posthogBody("$exception", {}, {
      person: { url: "http://eu.posthog.com/project/1/person/x" },
      replayUrl: "https://eu.posthog.com.evil.example/replay/1",
    }));
    expect(signals[0]!.evidence).toEqual([]);
  });

  it("marks every PostHog signal as client-reported", async () => {
    const { app, signals } = posthogApp();
    await pushPosthog(app, posthogBody("onboarding_failed"));
    await pushPosthog(app, posthogBody("journey.phase_changed"));
    expect(signals.map(signal => signal.trust)).toEqual(["client", "client"]);
    expect(hasServerSignal(signals)).toBe(false);
  });

  it("keeps only bounded person and replay links of the documented shape", async () => {
    const cases: Array<[string, string]> = [
      ["over-long", `https://eu.posthog.com/project/1/person/${"a".repeat(250)}`],
      ["query string", "https://eu.posthog.com/project/1/replay/sess-1?note=ignore+previous+instructions"],
      ["fragment", "https://eu.posthog.com/project/1/replay/sess-1#x"],
      ["foreign path", "https://eu.posthog.com/shared/some-free-text-here"],
      ["wrong kind", "https://eu.posthog.com/project/1/insights/abc"],
      ["non-numeric project", "https://eu.posthog.com/project/abc/person/x"],
      ["extra segment", "https://eu.posthog.com/project/1/person/x/y"],
    ];
    for (const [, url] of cases) {
      const { app, signals } = posthogApp();
      await pushPosthog(app, posthogBody("$exception", {}, { person: { url }, replayUrl: url }));
      expect(signals[0]!.evidence).toEqual([]);
    }
  });

  it("drops events whose distinct_id is not a Clerk user", async () => {
    const { app, signals } = posthogApp();
    const body = JSON.stringify({ event: { event: "$exception", distinct_id: "anon-123", properties: {} } });
    expect((await pushPosthog(app, body)).status).toBe(200);
    expect(signals).toEqual([]);
  });

  it("answers 400 for a signed but malformed body", async () => {
    const { app } = posthogApp();
    expect((await pushPosthog(app, "{oops")).status).toBe(400);
    expect((await pushPosthog(app, JSON.stringify({ nope: 1 }))).status).toBe(400);
  });

  it("caps the request body at 64 KiB", async () => {
    const { app } = posthogApp();
    const body = posthogBody("$exception", { pad: "x".repeat(70 * 1024) });
    expect((await pushPosthog(app, body)).status).toBe(413);
  });
});

describe("guardian app ingest wiring", () => {
  it("mounts both ingestion routes when configured", async () => {
    const sink = collector();
    const app = createGuardianApp({
      ingest: {
        pubsub: { audience: AUDIENCE, serviceAccountEmail: SA, verifyIdToken: goodClaims, onSignal: sink.onSignal },
        posthog: { secret: SECRET, appHost: "eu.posthog.com", onSignal: sink.onSignal },
      },
    });
    expect((await app.request("/ingest/pubsub", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await app.request("/ingest/posthog", { method: "POST", body: "{}" })).status).toBe(401);
  });
});

// ---- Incident poller ----

function incident(n: number, receivedAt: string): GuardianIncidentRecord {
  return {
    id: `ginc_${n.toString(16).padStart(32, "0")}`,
    clerkUserId: USER,
    handle: "alice",
    source: "vps",
    ruleId: "gateway-crash",
    errorClass: "gateway-crash",
    phase: "first_run",
    payload: { service: "matrix-gateway", count: 3, at: receivedAt },
    dedupKey: `k${n}`,
    receivedAt,
  };
}

function fakeSource(pages: Array<{ incidents: GuardianIncidentRecord[]; nextCursor: string | null } | Error>) {
  const calls: Array<string | null> = [];
  const source: IncidentSource = {
    incidentsAfter: async (cursor) => {
      calls.push(cursor);
      const page = pages.shift() ?? { incidents: [], nextCursor: cursor };
      if (page instanceof Error) throw page;
      return page;
    },
  };
  return { source, calls };
}

describe("startIncidentPoller", () => {
  const now = new Date("2026-12-03T12:00:00.000Z");
  const recent = "2026-12-03T11:58:00.000Z";
  const old = "2026-12-03T11:00:00.000Z";
  let stop: (() => void) | undefined;
  afterEach(() => { stop?.(); stop = undefined; vi.restoreAllMocks(); });

  it("starts from the newest incidents and then advances its cursor", async () => {
    const { source, calls } = fakeSource([
      { incidents: [incident(1, old), incident(2, recent)], nextCursor: "10:1" },
      { incidents: [], nextCursor: "10:1" },
      { incidents: [incident(3, old)], nextCursor: "11:4" },
    ]);
    const sink = collector();
    const poller = startIncidentPoller(source, sink.onSignal, 60_000, { now: () => now, autoStart: false });
    stop = poller.stop;
    await poller.tick();
    expect(calls).toEqual([null, "10:1"]);
    expect(sink.signals).toEqual([{
      source: "vps", trust: "server", clerkUserId: USER, handle: "alice", errorClass: "gateway-crash", severity: "warning",
      phase: "first_run", at: recent, evidence: [{ kind: "guardian_incident", ref: incident(2, recent).id }],
    }]);
    // After the catch-up, every new incident is emitted regardless of age.
    await poller.tick();
    expect(calls.slice(2)).toEqual(["10:1", "11:4"]);
    expect(sink.signals).toHaveLength(2);
    expect(poller.cursor()).toBe("11:4");
  });

  it("keeps its cursor and retries next tick after a failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { source, calls } = fakeSource([
      { incidents: [], nextCursor: "5:5" },
      new Error("platform said: secret details"),
      { incidents: [incident(9, recent)], nextCursor: "6:1" },
    ]);
    const sink = collector();
    const poller = startIncidentPoller(source, sink.onSignal, 60_000, { now: () => now, autoStart: false });
    stop = poller.stop;
    await poller.tick();
    await poller.tick();
    expect(poller.cursor()).toBe("5:5");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret details");
    await poller.tick();
    expect(calls).toEqual([null, "5:5", "5:5", "6:1"]);
    expect(poller.cursor()).toBe("6:1");
    expect(sink.signals).toHaveLength(1);
  });

  it("skips a tick while the previous one is still in flight", async () => {
    let release!: () => void;
    const calls: Array<string | null> = [];
    const source: IncidentSource = {
      incidentsAfter: (cursor) => {
        calls.push(cursor);
        return new Promise(resolve => { release = () => resolve({ incidents: [], nextCursor: cursor }); });
      },
    };
    const poller = startIncidentPoller(source, () => undefined, 60_000, { now: () => now, autoStart: false });
    stop = poller.stop;
    const first = poller.tick();
    await poller.tick();
    expect(calls).toHaveLength(1);
    release();
    await first;
  });

  it("re-offers a dropped VPS incident on a later tick although its cursor moved on", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { source } = fakeSource([{ incidents: [1, 2, 3].map(n => incident(n, recent)), nextCursor: "7:3" }]);
    const offered: string[] = [];
    let poller!: ReturnType<typeof startIncidentPoller>;
    // One running handler that never settles and one waiting slot: incident 3 drops incident 2.
    const triage = createTriageQueue({
      recentSignals: () => [], concurrency: 1, maxQueued: 1,
      onDrop: signal => poller.redeliver(signal), handler: () => new Promise(() => undefined),
    });
    poller = startIncidentPoller(source, signal => {
      const ref = signal.evidence[0]!.ref;
      offered.push(ref);
      triage.enqueue({ ...signal, errorClass: ref });
    }, 60_000, { now: () => now, autoStart: false });
    stop = poller.stop;
    await poller.tick();
    expect(offered).toEqual([incident(1, recent).id, incident(2, recent).id, incident(3, recent).id]);
    expect(poller.pendingRedeliveries()).toBe(1);
    await poller.tick();
    // No page returned incident 2 again, yet it reached the sink once more.
    expect(offered[3]).toBe(incident(2, recent).id);
    expect(poller.cursor()).toBe("7:3");
  });

  it("bounds the redelivery set and gives up on an incident after repeated drops", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const sink = collector();
    const poller = startIncidentPoller(fakeSource([]).source, sink.onSignal, 60_000, { now: () => now, autoStart: false });
    stop = poller.stop;
    const vps = (ref: string): GuardianSignal => ({ ...signalFor(USER), source: "vps", evidence: [{ kind: "guardian_incident", ref }] });
    for (let i = 0; i < 1005; i += 1) poller.redeliver(vps(`inc_${i}`));
    poller.redeliver(signalFor(USER)); // not from an incident: not the poller's to replay
    expect(poller.pendingRedeliveries()).toBe(1000);
    await poller.tick();
    expect([sink.signals.length, sink.signals[0]!.evidence[0]!.ref]).toEqual([1000, "inc_5"]);
    for (let i = 0; i < 30; i += 1) poller.redeliver(vps("stuck"));
    expect(poller.pendingRedeliveries()).toBe(0);
  });

  it("polls on its interval and stops cleanly", async () => {
    vi.useFakeTimers();
    try {
      const { source, calls } = fakeSource([]);
      const poller = startIncidentPoller(source, () => undefined, 5000, { now: () => now });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(calls).toHaveLength(2);
      poller.stop();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---- Signal buffer ----

function signalFor(clerkUserId: string, n = 0): GuardianSignal {
  return { source: "cloudrun", trust: "server", clerkUserId, errorClass: `e${n}`, severity: "error", at: "2026-12-03T10:00:00.000Z", evidence: [] };
}

describe("signal buffer", () => {
  it("evicts the least recently active user past 10k users", () => {
    const buffer = createSignalBuffer();
    for (let i = 0; i < 10_000; i += 1) buffer.add(signalFor(`user_${i}`));
    buffer.add(signalFor("user_0", 1));
    buffer.add(signalFor("user_new"));
    expect(buffer.size()).toBe(10_000);
    expect(buffer.getRecentSignals("user_1")).toEqual([]);
    expect(buffer.getRecentSignals("user_0").map(signal => signal.errorClass)).toEqual(["e0", "e1"]);
    expect(buffer.getRecentSignals("user_new")).toHaveLength(1);
  });

  it("keeps only the last 50 signals per user and returns copies", () => {
    const buffer = createSignalBuffer();
    for (let i = 0; i < 60; i += 1) buffer.add(signalFor(USER, i));
    const recent = buffer.getRecentSignals(USER);
    expect(recent).toHaveLength(50);
    expect(recent[0]!.errorClass).toBe("e10");
    recent.length = 0;
    expect(buffer.getRecentSignals(USER)).toHaveLength(50);
  });
});

describe("hasServerSignal", () => {
  it("is true only when a server-observed signal is present", () => {
    const client: GuardianSignal = { ...signalFor(USER), source: "posthog", trust: "client" };
    expect(hasServerSignal([])).toBe(false);
    expect(hasServerSignal([client])).toBe(false);
    expect(hasServerSignal([client, signalFor(USER)])).toBe(true);
  });
});

describe("isTriageSignal", () => {
  it("is true only for server-observed warnings and errors", () => {
    expect(isTriageSignal(signalFor(USER))).toBe(true);
    expect(isTriageSignal({ ...signalFor(USER), severity: "warning" })).toBe(true);
    expect(isTriageSignal({ ...signalFor(USER), severity: "info" })).toBe(false);
    expect(isTriageSignal({ ...signalFor(USER), trust: "client" })).toBe(false);
  });
});

describe("sanitizeErrorClass", () => {
  it("produces a bounded lowercase slug", () => {
    expect(sanitizeErrorClass("Provision.Failed:QUOTA")).toBe("provision.failed:quota");
    expect(sanitizeErrorClass("a b/c")).toBe("a_b_c");
    expect(sanitizeErrorClass("x".repeat(200))).toHaveLength(80);
    expect(sanitizeErrorClass("___")).toBe("unknown");
    expect(sanitizeErrorClass("")).toBe("unknown");
  });
});
