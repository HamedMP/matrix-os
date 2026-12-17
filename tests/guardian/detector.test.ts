import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuardianUsersResponseSchema } from "@matrix-os/contracts/onboarding-guardian";
import {
  evaluateStalls,
  runDetectorLoop,
  type DetectorPlatform,
  type GuardianUser,
  type StallRule,
} from "../../packages/guardian/src/detector.js";
import { createTriageQueue, type TriageItem } from "../../packages/guardian/src/queue.js";
import { createPlatformClient, PlatformClientError, type GuardianUsersPage } from "../../packages/guardian/src/platform-client.js";
import type { GuardianSignal } from "../../packages/guardian/src/signals.js";

const NOW = new Date("2026-12-03T12:00:00.000Z");
const RULES: StallRule[] = [
  { phase: "payment_settling", maxDurationSeconds: 600, severity: "warning" },
  { phase: "provisioning", maxDurationSeconds: 900, severity: "warning" },
  { phase: "first_run", maxDurationSeconds: 1800, severity: "warning" },
  { phase: "ready_without_chat", maxDurationSeconds: 86400, severity: "info" },
];

function user(overrides: Partial<GuardianUser> & { phase?: string; enteredSecondsAgo?: number } = {}): GuardianUser {
  const { phase = "provisioning", enteredSecondsAgo = 0, ...rest } = overrides;
  return {
    clerkUserId: "user_alice",
    handle: "alice",
    journey: { phase: phase as GuardianUser["journey"]["phase"] },
    phaseEnteredAt: new Date(NOW.getTime() - enteredSecondsAgo * 1000).toISOString(),
    stalledSince: null,
    muted: false,
    messagesToday: 0,
    firstChatOkAt: null,
    windowEndsAt: "2026-12-10T00:00:00.000Z",
    ...rest,
  };
}

function signal(overrides: Partial<GuardianSignal> = {}): GuardianSignal {
  return {
    source: "cloudrun",
    trust: "server",
    clerkUserId: "user_alice",
    errorClass: "checkout:failed",
    severity: "error",
    at: NOW.toISOString(),
    evidence: [],
    ...overrides,
  };
}

describe("evaluateStalls", () => {
  it.each([
    ["payment_settling", 600],
    ["provisioning", 900],
    ["first_run", 1800],
  ])("fires for %s only once the phase outlasts %ss", (phase, seconds) => {
    expect(evaluateStalls([user({ phase, enteredSecondsAgo: seconds })], RULES, NOW)).toEqual([]);
    const fired = evaluateStalls([user({ phase, enteredSecondsAgo: seconds + 1 })], RULES, NOW);
    expect(fired).toEqual([{
      source: "stall",
      trust: "server",
      clerkUserId: "user_alice",
      handle: "alice",
      errorClass: `stall:${phase}`,
      severity: "warning",
      phase,
      at: new Date(NOW.getTime() - 1000).toISOString(),
      evidence: [{ kind: "stall_rule", ref: phase }],
    }]);
  });

  it("maps ready without a first chat to ready_without_chat at exactly 24 h + 1 s", () => {
    expect(evaluateStalls([user({ phase: "ready", enteredSecondsAgo: 86400 })], RULES, NOW)).toEqual([]);
    const [fired] = evaluateStalls([user({ phase: "ready", enteredSecondsAgo: 86401 })], RULES, NOW);
    expect(fired).toMatchObject({ errorClass: "stall:ready_without_chat", phase: "ready", trust: "server", source: "stall" });
  });

  it("does not fire ready_without_chat once the first chat succeeded or when the platform omits it", () => {
    const chatted = user({ phase: "ready", enteredSecondsAgo: 90000, firstChatOkAt: NOW.toISOString() });
    const unknown = user({ phase: "ready", enteredSecondsAgo: 90000 });
    delete (unknown as { firstChatOkAt?: unknown }).firstChatOkAt;
    expect(evaluateStalls([chatted, unknown], RULES, NOW)).toEqual([]);
  });

  it("still detects a stalled muted user, so the team gets a case (sending is gated later)", () => {
    const [fired] = evaluateStalls([user({ clerkUserId: "user_muted", muted: true, enteredSecondsAgo: 5000 })], RULES, NOW);
    expect(fired).toMatchObject({ clerkUserId: "user_muted", errorClass: "stall:provisioning" });
  });

  it("skips ended windows, phases without a rule and unknown phases", () => {
    const users = [
      user({ clerkUserId: "user_closed", windowEndsAt: NOW.toISOString(), enteredSecondsAgo: 5000 }),
      user({ clerkUserId: "user_plan", phase: "plan_required", enteredSecondsAgo: 999_999 }),
      user({ clerkUserId: "user_bogus", phase: "bogus_phase", enteredSecondsAgo: 999_999 }),
      user({ clerkUserId: "user_baddate", phaseEnteredAt: "not-a-date", enteredSecondsAgo: 5000 }),
    ];
    expect(() => evaluateStalls(users, RULES, NOW)).not.toThrow();
    expect(evaluateStalls(users, RULES, NOW)).toEqual([]);
  });

  it("skips a user whose window end cannot be parsed (fails closed)", () => {
    expect(evaluateStalls([user({ windowEndsAt: "garbage", enteredSecondsAgo: 5000 })], RULES, NOW)).toEqual([]);
  });

  it("skips an unknown phase even when a rule row carries its name", () => {
    const rules = [...RULES, { phase: "future_phase", maxDurationSeconds: 1, severity: "warning" }];
    expect(evaluateStalls([user({ phase: "future_phase", enteredSecondsAgo: 5000 })], rules, NOW)).toEqual([]);
  });

  it("omits the handle for users without a computer", () => {
    const [fired] = evaluateStalls([user({ handle: null, phase: "payment_settling", enteredSecondsAgo: 700 })], RULES, NOW);
    expect(fired).not.toHaveProperty("handle");
  });
});

describe("contract", () => {
  it("parses a users page with an unknown phase and still yields stalls for the other users", async () => {
    const body = {
      users: [
        user({ clerkUserId: "user_new", phase: "brand_new_phase", enteredSecondsAgo: 99_999 }),
        user({ clerkUserId: "user_stuck", enteredSecondsAgo: 901 }),
      ],
      nextCursor: null,
    };
    const fetchImpl = async () => new Response(JSON.stringify(body), { status: 200 });
    const client = createPlatformClient({ url: "https://platform.internal", token: "t".repeat(40), fetchImpl });
    const page = await client.listUsers(null);
    expect(page.users).toHaveLength(2);
    expect(evaluateStalls(page.users, RULES, NOW).map(s => s.clerkUserId)).toEqual(["user_stuck"]);
  });

  it("carries first chat and window end through the users response", () => {
    const parsed = GuardianUsersResponseSchema.parse({ users: [user()], nextCursor: null });
    expect(parsed.users[0]).toMatchObject({ firstChatOkAt: null, windowEndsAt: "2026-12-10T00:00:00.000Z" });
  });
});

// ---- Triage queue ----

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

const flush = () => new Promise<void>(r => setImmediate(r));

describe("triage queue", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("never runs more than 20 handlers at once", async () => {
    const gate = deferred();
    let running = 0;
    let peak = 0;
    const queue = createTriageQueue({
      recentSignals: () => [],
      handler: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await gate.promise;
        running -= 1;
      },
    });
    for (let i = 0; i < 60; i += 1) queue.enqueue(signal({ clerkUserId: `user_${i}` }));
    await flush();
    expect(peak).toBe(20);
    expect(queue.stats()).toEqual({ running: 20, queued: 40 });
    gate.resolve();
    await queue.stop();
    expect(peak).toBe(20);
  });

  it("drops the oldest queued item on the 501st enqueue and warns without user content", async () => {
    const gate = deferred();
    const handled: string[] = [];
    const queue = createTriageQueue({
      concurrency: 1,
      recentSignals: () => [],
      handler: async (item) => { handled.push(item.clerkUserId); await gate.promise; },
    });
    queue.enqueue(signal({ clerkUserId: "user_running" }));
    await flush();
    for (let i = 0; i < 501; i += 1) queue.enqueue(signal({ clerkUserId: `user_q${i}` }));
    expect(queue.stats()).toEqual({ running: 1, queued: 500 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).not.toContain("user_");
    // The dropped item's key is released, so the same signal can be triaged again.
    expect(queue.enqueue(signal({ clerkUserId: "user_q0" }))).toBe("queued");
    expect(warn).toHaveBeenCalledTimes(2);
    gate.resolve();
    for (let i = 0; i < 50 && queue.stats().queued + queue.stats().running > 0; i += 1) await flush();
    await queue.stop();
    expect(handled).toHaveLength(501);
    expect(handled.at(-1)).toBe("user_q0");
    expect(handled).not.toContain("user_q1");
    expect(handled).toContain("user_q500");
  });

  it("reports each dropped item's signal through onDrop", async () => {
    const gate = deferred();
    const dropped: GuardianSignal[] = [];
    const queue = createTriageQueue({
      concurrency: 1,
      maxQueued: 1,
      recentSignals: () => [],
      handler: () => gate.promise,
      onDrop: s => dropped.push(s),
    });
    queue.enqueue(signal({ clerkUserId: "user_running" }));
    await flush();
    queue.enqueue(signal({ clerkUserId: "user_first" }));
    queue.enqueue(signal({ clerkUserId: "user_second" }));
    expect(dropped.map(s => s.clerkUserId)).toEqual(["user_first"]);
    gate.resolve();
    await queue.stop();
  });

  it("dedups by user, error class and UTC hour of the signal", async () => {
    const items: TriageItem[] = [];
    const queue = createTriageQueue({ recentSignals: () => [], handler: async (item) => { items.push(item); } });
    expect(queue.enqueue(signal({ at: "2026-12-03T12:00:00.000Z" }))).toBe("queued");
    expect(queue.enqueue(signal({ at: "2026-12-03T12:59:59.000Z" }))).toBe("duplicate");
    expect(queue.enqueue(signal({ at: "2026-12-03T13:00:00.000Z" }))).toBe("queued");
    expect(queue.enqueue(signal({ errorClass: "stall:provisioning" }))).toBe("queued");
    expect(queue.enqueue(signal({ clerkUserId: "user_bob" }))).toBe("queued");
    for (let i = 0; i < 20 && queue.stats().queued + queue.stats().running > 0; i += 1) await flush();
    await queue.stop();
    expect(items.map(item => item.key).sort()).toEqual([
      "user_alice:checkout:failed:2026-12-03T12",
      "user_alice:checkout:failed:2026-12-03T13",
      "user_alice:stall:provisioning:2026-12-03T12",
      "user_bob:checkout:failed:2026-12-03T12",
    ]);
  });

  it("runs one handler per user at a time while other users run in parallel", async () => {
    const gate = deferred();
    const active = new Map<string, number>();
    let overlap = false;
    const started: string[] = [];
    const queue = createTriageQueue({
      recentSignals: () => [],
      handler: async (item) => {
        const count = (active.get(item.clerkUserId) ?? 0) + 1;
        if (count > 1) overlap = true;
        active.set(item.clerkUserId, count);
        started.push(item.key);
        await gate.promise;
        active.set(item.clerkUserId, (active.get(item.clerkUserId) ?? 1) - 1);
      },
    });
    queue.enqueue(signal({ errorClass: "stall:provisioning" }));
    queue.enqueue(signal({ errorClass: "vps:incident" }));
    queue.enqueue(signal({ clerkUserId: "user_bob" }));
    await flush();
    // Alice's second diagnosis waits for her first; Bob is not blocked by Alice.
    expect(started).toEqual([
      "user_alice:stall:provisioning:2026-12-03T12",
      "user_bob:checkout:failed:2026-12-03T12",
    ]);
    expect(queue.stats()).toEqual({ running: 2, queued: 1 });
    gate.resolve();
    for (let i = 0; i < 20 && queue.stats().queued + queue.stats().running > 0; i += 1) await flush();
    await queue.stop();
    expect(started).toHaveLength(3);
    expect(overlap).toBe(false);
  });

  it("caps dedup memory and evicts the oldest keys", async () => {
    const queue = createTriageQueue({ dedupCap: 2, maxQueued: 10, recentSignals: () => [], handler: async () => undefined });
    queue.enqueue(signal({ clerkUserId: "user_a" }));
    queue.enqueue(signal({ clerkUserId: "user_b" }));
    queue.enqueue(signal({ clerkUserId: "user_c" }));
    expect(queue.enqueue(signal({ clerkUserId: "user_c" }))).toBe("duplicate");
    expect(queue.enqueue(signal({ clerkUserId: "user_a" }))).toBe("queued");
    await queue.stop();
  });

  it("R17: never triages a user whose recent signals are client-only", async () => {
    const handled: TriageItem[] = [];
    const buffered: GuardianSignal[] = [signal({ source: "posthog", trust: "client", errorClass: "ui:error" })];
    const queue = createTriageQueue({ recentSignals: () => buffered, handler: async (item) => { handled.push(item); } });
    expect(queue.enqueue(signal({ source: "posthog", trust: "client" }))).toBe("client_only");
    buffered.push(signal({ source: "cloudrun", trust: "server", errorClass: "checkout:timeout" }));
    // A client signal corroborated by a buffered server signal is triaged.
    expect(queue.enqueue(signal({ source: "posthog", trust: "client" }))).toBe("queued");
    await queue.stop();
    expect(handled).toHaveLength(1);
    expect(handled[0]!.signals.some(s => s.trust === "server")).toBe(true);
  });

  it("C1: server info signals are context only and never start triage, even beside a client error", async () => {
    const handled: TriageItem[] = [];
    const buffered: GuardianSignal[] = [signal({ severity: "info", errorClass: "journey.phase" })];
    const queue = createTriageQueue({ recentSignals: () => buffered, handler: async (item) => { handled.push(item); } });
    expect(queue.enqueue(signal({ severity: "info", errorClass: "journey.phase", at: "2026-12-03T12:01:00.000Z" }))).toBe("context_only");
    expect(queue.enqueue(signal({ source: "posthog", trust: "client", errorClass: "ui:error" }))).toBe("context_only");
    // A server warning is triage-eligible and carries the buffered context with it.
    expect(queue.enqueue(signal({ severity: "warning", errorClass: "provision.slow" }))).toBe("queued");
    await queue.stop();
    expect(handled.map(item => item.signal.errorClass)).toEqual(["provision.slow"]);
  });

  it("logs a failing handler per item and keeps processing", async () => {
    const handled: string[] = [];
    const queue = createTriageQueue({
      concurrency: 1,
      recentSignals: () => [],
      handler: async (item) => {
        if (item.clerkUserId === "user_bad") throw new Error("boom user_bad");
        handled.push(item.clerkUserId);
      },
    });
    queue.enqueue(signal({ clerkUserId: "user_bad" }));
    queue.enqueue(signal({ clerkUserId: "user_good" }));
    await flush();
    await flush();
    await queue.stop();
    expect(handled).toEqual(["user_good"]);
    expect(error).toHaveBeenCalledWith("[guardian] triage handler failed:", "Error");
  });

  it("releases a failed item's key and reports it through onDrop, so the same signal can queue again", async () => {
    const dropped: GuardianSignal[] = [];
    let fail = true;
    const queue = createTriageQueue({
      recentSignals: () => [],
      handler: async () => { if (fail) throw new Error("case not saved"); },
      onDrop: s => dropped.push(s),
    });
    expect(queue.enqueue(signal())).toBe("queued");
    await flush();
    expect(dropped.map(s => s.clerkUserId)).toEqual(["user_alice"]);
    fail = false;
    expect(queue.enqueue(signal())).toBe("queued");
    await flush();
    expect(queue.enqueue(signal())).toBe("duplicate");
    expect(dropped).toHaveLength(1);
    await queue.stop();
  });

  it("stop starts nothing new and resolves after in-flight handlers, or after 30 s", async () => {
    vi.useFakeTimers();
    try {
      const gate = deferred();
      const started: string[] = [];
      const queue = createTriageQueue({
        concurrency: 1,
        recentSignals: () => [],
        handler: async (item) => { started.push(item.clerkUserId); await gate.promise; },
      });
      queue.enqueue(signal({ clerkUserId: "user_a" }));
      queue.enqueue(signal({ clerkUserId: "user_b" }));
      await vi.advanceTimersByTimeAsync(0);
      let stopped = false;
      const stopping = queue.stop().then(() => { stopped = true; });
      expect(queue.enqueue(signal({ clerkUserId: "user_c" }))).toBe("stopped");
      await vi.advanceTimersByTimeAsync(29_999);
      expect(stopped).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await stopping;
      expect(stopped).toBe(true);
      expect(started).toEqual(["user_a"]);
      gate.resolve();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stop resolves as soon as in-flight handlers finish", async () => {
    const gate = deferred();
    const queue = createTriageQueue({ recentSignals: () => [], handler: () => gate.promise });
    queue.enqueue(signal());
    await flush();
    const stopping = queue.stop();
    gate.resolve();
    await expect(stopping).resolves.toBeUndefined();
  });
});

// ---- Detector loop ----

function page(users: GuardianUser[], nextCursor: string | null): GuardianUsersPage {
  return { users, nextCursor } as GuardianUsersPage;
}

describe("runDetectorLoop", () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { error = vi.spyOn(console, "error").mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  function platform(pages: Record<string, GuardianUsersPage | Error>): DetectorPlatform & { calls: (string | null)[] } {
    const calls: (string | null)[] = [];
    return {
      calls,
      async listUsers(cursor) {
        calls.push(cursor);
        const result = pages[cursor ?? "start"];
        if (!result) throw new Error("unexpected cursor");
        if (result instanceof Error) throw result;
        return result;
      },
      async stallRules() { return RULES; },
    };
  }

  it("pages through every user each tick and emits each stall once", async () => {
    const source = platform({
      start: page([user({ clerkUserId: "user_a", enteredSecondsAgo: 901 })], "user_a"),
      user_a: page([user({ clerkUserId: "user_b", phase: "first_run", enteredSecondsAgo: 1801 })], null),
    });
    const emitted: GuardianSignal[] = [];
    const loop = runDetectorLoop({ platform: source, sink: s => emitted.push(s), now: () => NOW, autoStart: false });
    await loop.tick();
    await loop.tick();
    expect(source.calls).toEqual([null, "user_a", null, "user_a"]);
    expect(emitted.map(s => `${s.clerkUserId}:${s.errorClass}`)).toEqual(["user_a:stall:provisioning", "user_b:stall:first_run"]);
    loop.stop();
  });

  it("logs a failing page without the body and ends that tick", async () => {
    const source = platform({
      start: page([user({ clerkUserId: "user_a", enteredSecondsAgo: 901 })], "user_a"),
      user_a: new PlatformClientError("http", 503),
    });
    const emitted: GuardianSignal[] = [];
    const loop = runDetectorLoop({ platform: source, sink: s => emitted.push(s), now: () => NOW, autoStart: false });
    await loop.tick();
    expect(emitted).toHaveLength(1);
    expect(error).toHaveBeenCalledWith("[guardian] stall scan failed:", "platform request failed: http 503");
    loop.stop();
  });

  it("does not overlap ticks and runs every 30 s", async () => {
    vi.useFakeTimers();
    const gate = deferred();
    let calls = 0;
    const source: DetectorPlatform = {
      async listUsers() { calls += 1; await gate.promise; return page([], null); },
      async stallRules() { return RULES; },
    };
    const loop = runDetectorLoop({ platform: source, sink: () => undefined, now: () => NOW });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(1);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(2);
    loop.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(2);
  });

  it("rebuilds the snapshot cache on each completed scan so departed users are not evaluated", async () => {
    let clock = NOW;
    let users = [user({ clerkUserId: "user_a", enteredSecondsAgo: 800 })];
    const source: DetectorPlatform = {
      async listUsers() { return page(users, null); },
      async stallRules() { return RULES; },
    };
    const emitted: GuardianSignal[] = [];
    const loop = runDetectorLoop({ platform: source, sink: s => emitted.push(s), now: () => clock, autoStart: false });
    await loop.tick();
    users = [];
    await loop.tick();
    clock = new Date(NOW.getTime() + 200_000);
    loop.onSignal(signal({ clerkUserId: "user_a" }));
    expect(emitted).toEqual([]);
    loop.stop();
  });

  it("onSignal re-evaluates only that user from the last scan, without a platform call", async () => {
    let clock = NOW;
    const source = platform({
      start: page([
        user({ clerkUserId: "user_a", enteredSecondsAgo: 800 }),
        user({ clerkUserId: "user_b", enteredSecondsAgo: 800 }),
      ], null),
    });
    const emitted: GuardianSignal[] = [];
    const loop = runDetectorLoop({ platform: source, sink: s => emitted.push(s), now: () => clock, autoStart: false });
    await loop.tick();
    expect(emitted).toEqual([]);
    clock = new Date(NOW.getTime() + 200_000);
    loop.onSignal(signal({ clerkUserId: "user_a" }));
    loop.onSignal(signal({ clerkUserId: "user_unknown" }));
    loop.onSignal(signal({ clerkUserId: "user_a" }));
    expect(source.calls).toEqual([null]);
    expect(emitted.map(s => s.clerkUserId)).toEqual(["user_a"]);
    loop.stop();
  });

  it("re-emits a stall after forget, and after a sink that throws", async () => {
    const source = platform({ start: page([user({ clerkUserId: "user_a", enteredSecondsAgo: 901 })], null) });
    const emitted: GuardianSignal[] = [];
    let fail = true;
    const loop = runDetectorLoop({
      platform: source,
      sink: (s) => {
        if (fail) { fail = false; throw new Error("boom"); }
        emitted.push(s);
      },
      now: () => NOW,
      autoStart: false,
    });
    await loop.tick();
    expect(emitted).toEqual([]);
    await loop.tick();
    expect(emitted).toHaveLength(1);
    await loop.tick();
    expect(emitted).toHaveLength(1);
    loop.forget(emitted[0]!);
    await loop.tick();
    expect(emitted).toHaveLength(2);
    loop.stop();
  });

  it("a stall whose triage failed to save is triaged again on a later scan", async () => {
    const saved: string[] = [];
    let detector: ReturnType<typeof runDetectorLoop> | undefined;
    let attempts = 0;
    const queue = createTriageQueue({
      recentSignals: () => [],
      handler: async (item) => { attempts += 1; if (attempts === 1) throw new Error("db down"); saved.push(item.clerkUserId); },
      onDrop: s => detector?.forget(s),
    });
    const source = platform({ start: page([user({ clerkUserId: "user_a", enteredSecondsAgo: 901 })], null) });
    detector = runDetectorLoop({ platform: source, sink: s => { queue.enqueue(s); }, now: () => NOW, autoStart: false });
    await detector.tick();
    await flush();
    await detector.tick();
    await flush();
    expect(saved).toEqual(["user_a"]);
    detector.stop();
    await queue.stop();
  });

  it("a stall dropped by a full triage queue is triaged on a later scan", async () => {
    // Same wiring as main.ts: the queue's onDrop makes the detector forget the stall.
    const gate = deferred();
    const handled: string[] = [];
    let detector: ReturnType<typeof runDetectorLoop> | undefined;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const queue = createTriageQueue({
      concurrency: 1,
      maxQueued: 1,
      recentSignals: () => [],
      handler: async (item) => { handled.push(item.clerkUserId); await gate.promise; },
      onDrop: s => detector?.forget(s),
    });
    const source = platform({
      start: page([
        user({ clerkUserId: "user_a", enteredSecondsAgo: 901 }),
        user({ clerkUserId: "user_b", enteredSecondsAgo: 901 }),
        user({ clerkUserId: "user_c", enteredSecondsAgo: 901 }),
      ], null),
    });
    detector = runDetectorLoop({ platform: source, sink: s => { queue.enqueue(s); }, now: () => NOW, autoStart: false });
    await detector.tick();
    await flush();
    gate.resolve();
    for (let i = 0; i < 5; i += 1) {
      await detector.tick();
      for (let j = 0; j < 10; j += 1) await flush();
    }
    expect([...handled].sort()).toEqual(["user_a", "user_b", "user_c"]);
    detector.stop();
    await queue.stop();
  });

  it("exposes the last scan's snapshot for case handling", async () => {
    const source = platform({ start: page([user({ clerkUserId: "user_a", enteredSecondsAgo: 10 })], null) });
    const loop = runDetectorLoop({ platform: source, sink: () => {}, now: () => NOW, autoStart: false });
    expect(loop.user("user_a")).toBeUndefined();
    await loop.tick();
    expect(loop.user("user_a")?.clerkUserId).toBe("user_a");
    expect(loop.user("user_missing")).toBeUndefined();
    loop.stop();
  });
});
