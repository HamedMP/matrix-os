import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiagnoseInput, DiagnoseResult } from "../../packages/guardian/src/agent/diagnose.js";
import type { GuardianToolUser } from "../../packages/guardian/src/agent/tools.js";
import { createCaseStore } from "../../packages/guardian/src/case-store.js";
import { handleTriage, retryFleetAlerts, retrySlackCases, retryUndeliveredMessages, type CaseDeps } from "../../packages/guardian/src/cases.js";
import { createGuardianStore, type GuardianStore } from "../../packages/guardian/src/db.js";
import { createFleetTracker } from "../../packages/guardian/src/fleet.js";
import { PlatformClientError } from "../../packages/guardian/src/platform-client.js";
import { triageKey, type TriageItem } from "../../packages/guardian/src/queue.js";
import type { GuardianSignal } from "../../packages/guardian/src/signals.js";
import { createPgliteGuardianDb, createPostgresGuardianDb, resetGuardianDb, type GuardianTestDb } from "./store-fixture.js";

const NOW = new Date("2026-12-03T10:15:00.000Z");
const DAY = "2026-12-03";
const TEXT = "Your Matrix computer is taking longer than usual to start. We are looking into it.";

function signal(overrides: Partial<GuardianSignal> = {}): GuardianSignal {
  return {
    source: "stall",
    trust: "server",
    clerkUserId: "user_A1",
    handle: "alice",
    errorClass: "stall:provisioning",
    severity: "warning",
    phase: "provisioning",
    at: "2026-12-03T10:10:00.000Z",
    evidence: [{ kind: "stall_rule", ref: "provisioning" }],
    ...overrides,
  };
}

function item(overrides: Partial<GuardianSignal> = {}, extra: GuardianSignal[] = []): TriageItem {
  const s = signal(overrides);
  return { key: triageKey(s), clerkUserId: s.clerkUserId, signal: s, signals: [s, ...extra] };
}

function snapshot(overrides: Partial<GuardianToolUser> = {}): GuardianToolUser {
  return {
    clerkUserId: "user_A1", handle: "alice", journey: { phase: "provisioning" }, phaseEnteredAt: "2026-12-03T09:00:00.000Z",
    stalledSince: null, muted: false, messagesToday: 0, firstChatOkAt: null, ...overrides,
  };
}

function result(overrides: Partial<DiagnoseResult> = {}): DiagnoseResult {
  return {
    diagnosis: "VPS boot timed out",
    confidence: 0.9,
    userMessage: TEXT,
    memoryUpdate: "boot timeout seen",
    costUsd: 0.04,
    sessionId: "sess-1",
    resumeCount: 0,
    ...overrides,
  };
}

describe("handleTriage", () => {
  let fixture: GuardianTestDb;
  let store: GuardianStore;
  let deps: CaseDeps;
  let diagnose: ReturnType<typeof vi.fn<(input: DiagnoseInput, options: { maxRunUsd: number }) => Promise<DiagnoseResult>>>;
  let sendMessage: ReturnType<typeof vi.fn>;
  let slackPost: ReturnType<typeof vi.fn>;
  let now: Date;

  // One migrated PGlite per file: booting one per test took over a second each.
  beforeAll(async () => { fixture = await createPgliteGuardianDb(); });
  afterAll(async () => { await fixture?.destroy(); });
  beforeEach(async () => {
    await resetGuardianDb(fixture.db);
    store = createGuardianStore(fixture.db);
    now = NOW;
    diagnose = vi.fn(async () => result());
    sendMessage = vi.fn(async () => "delivered");
    slackPost = vi.fn(async () => "1700000000.000100");
    deps = {
      store,
      cases: createCaseStore(fixture.db),
      fleet: createFleetTracker(fixture.db),
      diagnose,
      platform: { sendMessage },
      slack: { post: slackPost },
      config: { autosendPreVps: true, autosendVps: true, dailyBudgetUsd: 20, maxRunUsd: 0.5 },
      now: () => now,
    };
  });
  afterEach(() => { vi.restoreAllMocks(); });

  async function caseRow() {
    return fixture.db.selectFrom("guardian_cases").selectAll().executeTakeFirstOrThrow();
  }
  async function spend(): Promise<number> {
    const row = await fixture.db.selectFrom("guardian_spend").select("usd").where("day", "=", DAY).executeTakeFirst();
    return Number(row?.usd ?? 0);
  }
  const slackText = (call = 0) => String(slackPost.mock.calls[call]![0]);

  it("with autosend off posts a Slack case and does not send", async () => {
    deps.config = { ...deps.config, autosendPreVps: false, autosendVps: false };
    await handleTriage(item(), deps);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(slackPost).toHaveBeenCalledTimes(1);
    expect(slackText()).toContain("VPS boot timed out");
    const row = await caseRow();
    expect(row.message_status).toBe("not_sent");
    expect(row.diagnosis).toBe("VPS boot timed out");
    expect(row.slack_ts).toBe("1700000000.000100");
  });

  it("does not send below 0.7 confidence and sends at 0.7", async () => {
    diagnose.mockResolvedValueOnce(result({ confidence: 0.69 }));
    await handleTriage(item(), deps);
    expect(sendMessage).not.toHaveBeenCalled();

    diagnose.mockResolvedValueOnce(result({ confidence: 0.7 }));
    await handleTriage(item({ clerkUserId: "user_B2" }), deps);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const sent = sendMessage.mock.calls[0]![0] as { clerkUserId: string; incidentId: string; text: string; surface: string };
    expect(sent.clerkUserId).toBe("user_B2");
    // I1: the platform must deliver on the surface central gated autosend on.
    expect(sent.surface).toBe("pre_vps");
    expect(sent.text).toBe(TEXT);
    const row = await fixture.db.selectFrom("guardian_cases").selectAll().where("clerk_user_id", "=", "user_B2").executeTakeFirstOrThrow();
    expect(sent.incidentId).toBe(row.id);
    expect(row.message_status).toBe("delivered");
    expect(row.user_message).toBe(TEXT);
    expect(slackText(1)).toContain(TEXT);
    expect(slackText(1)).toContain("delivered");
  });

  it("does not send a null user message", async () => {
    diagnose.mockResolvedValueOnce(result({ userMessage: null }));
    await handleTriage(item(), deps);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("uses the pre-VPS flag before ready/first_run and the VPS flag after", async () => {
    deps.config = { ...deps.config, autosendPreVps: false, autosendVps: true };
    await handleTriage(item({ phase: "provisioning" }), deps);
    expect(sendMessage).not.toHaveBeenCalled();
    await handleTriage(item({ clerkUserId: "user_B2", phase: "first_run", errorClass: "stall:first_run" }), deps);
    expect(sendMessage).toHaveBeenCalledTimes(1);

    deps.config = { ...deps.config, autosendPreVps: true, autosendVps: false };
    await handleTriage(item({ clerkUserId: "user_C3", phase: "ready", errorClass: "stall:ready_without_chat" }), deps);
    await handleTriage(item({ clerkUserId: "user_D4", phase: "payment_settling", errorClass: "stall:payment_settling" }), deps);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect((sendMessage.mock.calls[1]![0] as { clerkUserId: string }).clerkUserId).toBe("user_D4");
  });

  it("prefers the platform snapshot's phase over the signal's", async () => {
    deps.config = { ...deps.config, autosendPreVps: false, autosendVps: true };
    deps.lookupUser = () => ({
      clerkUserId: "user_A1", handle: "alice", journey: { phase: "ready" }, phaseEnteredAt: "2026-12-03T09:00:00.000Z",
      stalledSince: null, muted: false, messagesToday: 0, firstChatOkAt: null,
    });
    await handleTriage(item({ phase: "provisioning" }), deps);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(diagnose.mock.calls[0]![0].user.journey.phase).toBe("ready");
  });

  it("opens no case, spends nothing and posts nothing without a server-trust signal (R17, C1)", async () => {
    await handleTriage(item({ source: "posthog", trust: "client", errorClass: "$exception", severity: "error" }), deps);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(diagnose).not.toHaveBeenCalled();
    expect(slackPost).not.toHaveBeenCalled();
    expect(await fixture.db.selectFrom("guardian_cases").selectAll().execute()).toEqual([]);
    expect(await spend()).toBe(0);
  });

  it("C1: server info context alone (a healthy journey.phase) opens no case and spends nothing", async () => {
    await handleTriage(item({ source: "cloudrun", errorClass: "journey.phase", severity: "info", evidence: [] }), deps);
    expect(diagnose).not.toHaveBeenCalled();
    expect(slackPost).not.toHaveBeenCalled();
    expect(await fixture.db.selectFrom("guardian_cases").selectAll().execute()).toEqual([]);
    expect(await spend()).toBe(0);
  });

  it("a muted user's stall still posts a Slack case but never sends", async () => {
    deps.lookupUser = () => snapshot({ muted: true });
    await handleTriage(item(), deps);
    expect(diagnose).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(slackPost).toHaveBeenCalledTimes(1);
    const row = await caseRow();
    expect(row.message_status).toBe("muted");
    expect(row.user_message).toBeNull();
  });

  it("does nothing for an existing case, even after a restart (R18)", async () => {
    const first = item();
    await handleTriage(first, deps);
    const restarted = { ...deps, fleet: createFleetTracker(fixture.db), cases: createCaseStore(fixture.db) };
    await handleTriage({ ...first }, restarted);
    expect(diagnose).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(slackPost).toHaveBeenCalledTimes(1);
  });

  it("reserves the haiku cap for known classes and settles to the actual cost", async () => {
    let reservedDuringRun = 0;
    diagnose.mockImplementationOnce(async () => {
      reservedDuringRun = await spend();
      return result({ costUsd: 0.04 });
    });
    await handleTriage(item(), deps);
    expect(reservedDuringRun).toBeCloseTo(0.1);
    expect(await spend()).toBeCloseTo(0.04);
    expect(diagnose.mock.calls[0]![0].knownClass).toBe(true);
    expect(diagnose.mock.calls[0]![1]).toEqual({ maxRunUsd: 0.5 });
  });

  it("reserves the full run cap for unknown classes", async () => {
    let reservedDuringRun = 0;
    diagnose.mockImplementationOnce(async () => {
      reservedDuringRun = await spend();
      return result({ costUsd: 0.3 });
    });
    await handleTriage(item({ source: "cloudrun", errorClass: "provision_failed:e42" }), deps);
    expect(diagnose.mock.calls[0]![0].knownClass).toBe(false);
    expect(reservedDuringRun).toBeCloseTo(0.5);
    expect(await spend()).toBeCloseTo(0.3);
  });

  it("posts 'diagnosis unavailable (budget)' without diagnosing when the budget is exhausted", async () => {
    deps.config = { ...deps.config, dailyBudgetUsd: 0.05 };
    const saveMemory = vi.spyOn(store, "saveMemory");
    await handleTriage(item(), deps);
    expect(diagnose).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(saveMemory).not.toHaveBeenCalled();
    expect(slackText()).toContain("diagnosis unavailable (budget)");
    expect((await caseRow()).message_status).toBe("budget_exhausted");
  });

  it("keeps the full reservation when the diagnosis timed out with no cost, and posts 'diagnosis unavailable'", async () => {
    diagnose.mockResolvedValueOnce(result({
      diagnosis: "unavailable", confidence: 0, userMessage: null, memoryUpdate: "old", costUsd: 0, sessionId: null, resumeCount: 0,
    }));
    await handleTriage(item(), deps);
    expect(await spend()).toBeCloseTo(0.1);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(slackText()).toContain("diagnosis unavailable");
    expect((await caseRow()).message_status).toBe("diagnosis_unavailable");
  });

  it("saves the memory update, session and resume count after a run", async () => {
    diagnose.mockResolvedValueOnce(result({ memoryUpdate: "notes v2", sessionId: "sess-9", resumeCount: 3 }));
    await store.saveMemory("user_A1", "notes v1", "sess-8", 2);
    await handleTriage(item(), deps);
    expect(diagnose.mock.calls[0]![0].memory).toEqual({ notes: "notes v1", sessionId: "sess-8", resumeCount: 2 });
    expect(await store.getMemory("user_A1")).toMatchObject({ notes: "notes v2", sessionId: "sess-9", resumeCount: 3 });
  });

  it("does not overwrite memory another worker saved during the diagnosis", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    diagnose.mockImplementationOnce(async () => { await store.saveMemory("user_A1", "other run", null, 0); return result(); });
    await handleTriage(item(), deps);
    expect(await store.getMemory("user_A1")).toMatchObject({ notes: "other run" });
  });

  it("never scopes log reads to a handle claimed by a signal", async () => {
    await handleTriage(item({ handle: "bob" }), deps);
    expect(diagnose.mock.calls[0]![0].user.handle).toBeNull();
  });

  it("escapes model text in the Slack case", async () => {
    diagnose.mockResolvedValueOnce(result({ diagnosis: "<!channel> & <@U123>" }));
    await handleTriage(item(), deps);
    expect(slackText()).not.toContain("<!channel>");
    expect(slackText()).toContain("&lt;!channel&gt; &amp; &lt;@U123&gt;");
  });

  it("redacts secrets, emails, links and paths from the model diagnosis before it reaches Slack", async () => {
    // Yuhan review (#4016): defense in depth if log text ever reaches the model.
    diagnose.mockResolvedValueOnce(result({
      diagnosis: "Boot failed for jane@example.com using sk-live-abcdef123456 (see https://internal.example/x and /home/matrix/home/secret.txt); token ghp_abcdefghijklmnop1234",
    }));
    await handleTriage(item(), deps);
    const text = slackText();
    for (const fragment of ["jane@example.com", "sk-live-abcdef123456", "internal.example", "/home/matrix", "secret.txt", "ghp_abcdefghijklmnop1234"]) {
      expect(text).not.toContain(fragment);
    }
    expect(text).toContain("Boot failed for");
    expect(text).toContain("[redacted]");
  });

  it("posts one fleet alert on the 3rd distinct user and no Slack case for the 4th, while still messaging them", async () => {
    deps.lookupUser = id => snapshot({ clerkUserId: id, handle: `handle-${id.slice(5)}` });
    for (const n of [1, 2, 3, 4]) {
      await handleTriage(item({ clerkUserId: `user_${n}`, handle: `handle-${n}`, errorClass: "provision_failed:e42", source: "cloudrun" }), deps);
    }
    const texts = slackPost.mock.calls.map(call => String(call[0]));
    expect(texts.filter(text => text.includes("Fleet pattern"))).toHaveLength(1);
    const cases = texts.filter(text => !text.includes("Fleet pattern"));
    expect(cases).toHaveLength(3);
    expect(cases.some(text => text.includes("handle-4"))).toBe(false);
    expect(cases.some(text => text.includes("handle-3"))).toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(4);
    const row = await fixture.db.selectFrom("guardian_cases").selectAll().where("clerk_user_id", "=", "user_4").executeTakeFirstOrThrow();
    expect(row.slack_ts).toBeNull();
    expect(row.message_status).toBe("delivered");
  });

  it("keeps per-user cases and retries the fleet alert until Slack confirms it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fleetPosts = () => slackPost.mock.calls.filter(call => String(call[0]).includes("Fleet pattern")).length;
    slackPost.mockImplementation(async (text: string) => { if (text.includes("Fleet pattern")) throw new Error("down"); return "1.1"; });
    const run = (n: number) => handleTriage(item({ clerkUserId: `user_${n}`, errorClass: "provision_failed:e42", source: "cloudrun" }), deps);
    for (const n of [1, 2, 3, 4]) await run(n);
    expect(slackPost.mock.calls.length - fleetPosts()).toBe(4);
    slackPost.mockImplementation(async () => "1.2");
    now = new Date(NOW.getTime() + 5 * 60_000);
    for (const _ of [1, 2]) await retryFleetAlerts(deps);
    expect(fleetPosts()).toBe(2);
    await run(5);
    expect(slackPost).toHaveBeenCalledTimes(6);
  });

  it("marks the case and posts Slack only when the platform is unreachable", async () => {
    sendMessage.mockRejectedValueOnce(new PlatformClientError("network"));
    await handleTriage(item(), deps);
    expect((await caseRow()).message_status).toBe("platform_unavailable");
    expect(slackText()).toContain("platform_unavailable");
  });

  it("does not fail the case when Slack fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    slackPost.mockRejectedValueOnce(Object.assign(new Error("boom"), { name: "SlackPostError" }));
    await handleTriage(item(), deps);
    expect((await caseRow()).message_status).toBe("delivered");
    expect(await store.getMemory("user_A1")).toMatchObject({ notes: "boot timeout seen" });
    expect(error.mock.calls.some(call => call.includes("SlackPostError"))).toBe(true);
  });

  it("keeps a case Slack failed to take and posts it on a later sweep without diagnosing or messaging again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    slackPost.mockRejectedValueOnce(Object.assign(new Error("boom"), { name: "SlackPostError" }));
    await handleTriage(item(), deps);
    expect((await caseRow()).slack_ts).toBeNull();
    const report = slackText();
    await retrySlackCases(deps);
    expect(slackPost).toHaveBeenCalledTimes(1);
    now = new Date(NOW.getTime() + 5 * 60_000);
    slackPost.mockRejectedValueOnce(Object.assign(new Error("boom"), { name: "SlackPostError" }));
    await retrySlackCases(deps);
    expect(slackPost).toHaveBeenCalledTimes(2);
    now = new Date(NOW.getTime() + 10 * 60_000);
    await retrySlackCases(deps);
    await retrySlackCases(deps);
    expect(slackPost).toHaveBeenCalledTimes(3);
    expect(slackText(2)).toBe(report);
    expect((await caseRow()).slack_ts).toBe("1700000000.000100");
    expect(diagnose).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("gives up a pending Slack case after 24 hours and logs it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    slackPost.mockRejectedValue(Object.assign(new Error("boom"), { name: "SlackPostError" }));
    await handleTriage(item(), deps);
    now = new Date(NOW.getTime() + 24 * 3_600_000 + 1000);
    await retrySlackCases(deps);
    expect(slackPost).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[guardian] slack case posts given up:", 1);
    expect(await caseRow()).toMatchObject({ slack_ts: null, slack_retry_after: null });
  });

  it("catches and logs an unexpected error by name only", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "getMemory").mockRejectedValueOnce(Object.assign(new Error("secret detail"), { name: "DbDown" }));
    await expect(handleTriage(item(), deps)).resolves.toBeUndefined();
    const logged = error.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("DbDown");
    expect(logged).not.toContain("secret detail");
  });

  it("rejects when the case cannot be saved, so the triage queue releases the item for a retry", async () => {
    vi.spyOn(store, "upsertCase").mockRejectedValueOnce(new Error("db down"));
    await expect(handleTriage(item(), deps)).rejects.toThrow("db down");
    expect(diagnose).not.toHaveBeenCalled();
    expect(slackPost).not.toHaveBeenCalled();
  });

  it("keeps a case whose spend reservation failed and diagnoses it on a later sweep, once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "reserveSpend").mockRejectedValueOnce(new Error("db blip"));
    deps.recentSignals = () => [signal()]; // the re-run reads the phase from the buffered signals
    await handleTriage(item(), deps);
    expect(diagnose).not.toHaveBeenCalled();
    expect(new Date((await caseRow()).retry_after!).getTime()).toBe(NOW.getTime() + 15 * 60_000);
    // A later trigger of the same case still stops at R18; the sweep owns recovery.
    await handleTriage(item(), deps);
    now = new Date(NOW.getTime() + 5 * 60_000);
    await retryUndeliveredMessages(deps);
    expect(diagnose).not.toHaveBeenCalled();
    now = new Date(NOW.getTime() + 16 * 60_000);
    await retryUndeliveredMessages(deps);
    expect(diagnose).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(await caseRow()).toMatchObject({ message_status: "delivered", retry_after: null, give_up_at: null });
    now = new Date(NOW.getTime() + 60 * 60_000);
    await retryUndeliveredMessages(deps);
    expect(diagnose).toHaveBeenCalledTimes(1);
  });

  it("gives up an unfinished case after 2 hours without diagnosing it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "reserveSpend").mockRejectedValue(new Error("db down"));
    await handleTriage(item(), deps);
    now = new Date(NOW.getTime() + 16 * 60_000);
    await retryUndeliveredMessages(deps);
    now = new Date(NOW.getTime() + 3 * 3_600_000);
    await retryUndeliveredMessages(deps);
    expect(diagnose).not.toHaveBeenCalled();
    expect(await caseRow()).toMatchObject({ message_status: "retry_expired", retry_after: null });
  });

  it("claims each unfinished case just before its run, so a slow run cannot let another worker take a later one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "reserveSpend").mockRejectedValueOnce(new Error("db blip")).mockRejectedValueOnce(new Error("db blip"));
    deps.recentSignals = (clerkUserId) => [signal({ clerkUserId })];
    await handleTriage(item(), deps);
    await handleTriage(item({ clerkUserId: "user_B2" }), deps);
    let otherWorker: string[] = [];
    diagnose.mockImplementationOnce(async () => {
      now = new Date(NOW.getTime() + 32 * 60_000); // the first run outlasts a claim made at sweep start
      otherWorker = (await deps.cases.claimDueRetries(now, 20)).map(claimed => claimed.clerk_user_id);
      return result();
    });
    now = new Date(NOW.getTime() + 16 * 60_000);
    await retryUndeliveredMessages(deps);
    expect(otherWorker).toContain("user_B2");
    expect(diagnose).toHaveBeenCalledTimes(1);
  });

  it("names the user and case in the Slack case when the user has no handle yet", async () => {
    await handleTriage(item(), deps);
    const row = await caseRow();
    expect(slackText()).toContain("*Handle:* (none)");
    expect(slackText()).toContain(`*User:* ${row.clerk_user_id} · *Case:* ${row.id}`);
  });

  it("never sends for an unknown or unparseable phase", async () => {
    await handleTriage(item({ phase: "weird_phase" }), deps);
    await handleTriage(item({ clerkUserId: "user_B2", phase: undefined }), deps);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(slackPost).toHaveBeenCalledTimes(2);
  });

  it("skips the send for a muted user but still posts the Slack case", async () => {
    deps.lookupUser = () => snapshot({ muted: true });
    await handleTriage(item(), deps);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(slackPost).toHaveBeenCalledTimes(1);
    expect((await caseRow()).message_status).toBe("muted");
  });

  describe("store failures after the reservation", () => {
    beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

    it("proceeds with empty memory when getMemory fails", async () => {
      vi.spyOn(store, "getMemory").mockRejectedValueOnce(Object.assign(new Error("x"), { name: "DbDown" }));
      await handleTriage(item(), deps);
      expect(diagnose.mock.calls[0]![0].memory).toEqual({ notes: "", sessionId: null, resumeCount: 0 });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(slackPost).toHaveBeenCalledTimes(1);
    });

    it("still sends and posts when settleSpend fails", async () => {
      vi.spyOn(store, "settleSpend").mockRejectedValueOnce(Object.assign(new Error("x"), { name: "DbDown" }));
      await handleTriage(item(), deps);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(slackPost).toHaveBeenCalledTimes(1);
      expect(await store.getMemory("user_A1")).toMatchObject({ notes: "boot timeout seen" });
    });

    it("still sends and posts when saveMemory fails", async () => {
      vi.spyOn(store, "saveMemory").mockRejectedValueOnce(Object.assign(new Error("x"), { name: "DbDown" }));
      await handleTriage(item(), deps);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(slackPost).toHaveBeenCalledTimes(1);
      expect(await spend()).toBeCloseTo(0.04);
    });

    it("still posts the Slack case when the case update fails", async () => {
      const cases = deps.cases;
      deps.cases = { ...cases, update: vi.fn(async () => { throw Object.assign(new Error("x"), { name: "DbDown" }); }) };
      await handleTriage(item(), deps);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(slackPost).toHaveBeenCalledTimes(1);
    });
  });

  describe("sleeping or unreachable VPS", () => {
    beforeEach(() => { deps.lookupUser = () => snapshot(); });

    it("records the status and retries the same message once after 10 minutes", async () => {
      sendMessage.mockResolvedValueOnce("vps_asleep");
      await handleTriage(item(), deps);
      const row = await caseRow();
      expect(row.message_status).toBe("vps_asleep");
      expect(new Date(row.retry_after!).getTime()).toBe(NOW.getTime() + 10 * 60_000);
      expect(new Date(row.give_up_at!).getTime()).toBe(NOW.getTime() + 24 * 3_600_000);

      now = new Date(NOW.getTime() + 5 * 60_000);
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(1);

      now = new Date(NOW.getTime() + 11 * 60_000);
      sendMessage.mockResolvedValueOnce("delivered");
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(sendMessage.mock.calls[1]![0]).toEqual(sendMessage.mock.calls[0]![0]);
      expect((await caseRow()).message_status).toBe("delivered");
      expect(slackPost.mock.calls.at(-1)![1]).toEqual({ threadTs: "1700000000.000100" });

      now = new Date(NOW.getTime() + 30 * 60_000);
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(2);
    });

    it("retries only once even when the VPS is still unreachable", async () => {
      sendMessage.mockResolvedValue("vps_unreachable");
      await handleTriage(item(), deps);
      now = new Date(NOW.getTime() + 11 * 60_000);
      await retryUndeliveredMessages(deps);
      now = new Date(NOW.getTime() + 60 * 60_000);
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(2);
      const row = await caseRow();
      expect(row.message_status).toBe("vps_unreachable");
      expect(row.retry_after).toBeNull();
    });

    it("gives up after 24 hours", async () => {
      sendMessage.mockResolvedValueOnce("vps_asleep");
      await handleTriage(item(), deps);
      now = new Date(NOW.getTime() + 25 * 3_600_000);
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const row = await caseRow();
      expect(row.message_status).toBe("retry_expired");
      expect(row.retry_after).toBeNull();
    });

    it("sends the vps surface for a ready user and records surface_mismatch as final with a Slack note", async () => {
      deps.lookupUser = () => snapshot({ journey: { phase: "ready" } });
      sendMessage.mockResolvedValueOnce("surface_mismatch");
      await handleTriage(item(), deps);
      expect((sendMessage.mock.calls[0]![0] as { surface: string }).surface).toBe("vps");
      const row = await caseRow();
      expect(row.message_status).toBe("surface_mismatch");
      expect(row.retry_after).toBeNull();
      expect(slackText()).toContain("surface_mismatch");
      now = new Date(NOW.getTime() + 11 * 60_000);
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it("retries with the surface the case was gated on", async () => {
      sendMessage.mockResolvedValueOnce("vps_asleep");
      await handleTriage(item(), deps);
      now = new Date(NOW.getTime() + 11 * 60_000);
      sendMessage.mockResolvedValueOnce("delivered");
      await retryUndeliveredMessages(deps);
      expect((sendMessage.mock.calls[1]![0] as { surface: string }).surface).toBe("pre_vps");
    });

    it("treats other platform statuses, including vps_delivery_failed, as final", async () => {
      sendMessage.mockResolvedValueOnce("vps_delivery_failed");
      await handleTriage(item(), deps);
      expect((await caseRow()).retry_after).toBeNull();
      sendMessage.mockResolvedValueOnce("daily_limit");
      await handleTriage(item({ clerkUserId: "user_B2" }), deps);
      expect(await fixture.db.selectFrom("guardian_cases").select("retry_after").where("retry_after", "is not", null).execute()).toEqual([]);
    });

    async function retryAfterChange(change: () => void): Promise<void> {
      sendMessage.mockResolvedValueOnce("vps_asleep");
      await handleTriage(item(), deps);
      change();
      now = new Date(NOW.getTime() + 11 * 60_000);
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const row = await caseRow();
      expect(row.message_status).toBe("retry_abandoned");
      expect(row.retry_after).toBeNull();
    }

    it("abandons the retry when the surface's autosend flag is off at retry time", async () => {
      await retryAfterChange(() => { deps.config = { ...deps.config, autosendPreVps: false }; });
    });

    it("abandons the retry when the user is now muted", async () => {
      await retryAfterChange(() => { deps.lookupUser = () => snapshot({ muted: true }); });
    });

    it("abandons the retry when the user moved to another surface", async () => {
      await retryAfterChange(() => { deps.lookupUser = () => snapshot({ journey: { phase: "ready" } }); });
    });

    it("abandons the retry when a present snapshot has an unknown phase", async () => {
      await retryAfterChange(() => { deps.lookupUser = () => snapshot({ journey: { phase: "weird_phase" } }); });
    });

    it("re-arms the retry while the snapshot is missing and sends once it appears", async () => {
      sendMessage.mockResolvedValueOnce("vps_asleep");
      await handleTriage(item(), deps);
      deps.lookupUser = () => undefined;
      now = new Date(NOW.getTime() + 11 * 60_000);
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      let row = await caseRow();
      expect(row.message_status).toBe("vps_asleep");
      expect(new Date(row.retry_after!).getTime()).toBe(now.getTime() + 60_000);

      deps.lookupUser = () => snapshot();
      now = new Date(now.getTime() + 61_000);
      sendMessage.mockResolvedValueOnce("delivered");
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(2);
      row = await caseRow();
      expect(row.message_status).toBe("delivered");
      expect(row.retry_after).toBeNull();
    });

    it("expires the retry when a re-arm would pass give_up_at", async () => {
      sendMessage.mockResolvedValueOnce("vps_asleep");
      await handleTriage(item(), deps);
      deps.lookupUser = () => undefined;
      now = new Date(NOW.getTime() + 24 * 3_600_000 - 30_000);
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const row = await caseRow();
      expect(row.message_status).toBe("retry_expired");
      expect(row.retry_after).toBeNull();
    });

    it("hands unsent claims back when shutdown stops the sweep", async () => {
      sendMessage.mockResolvedValue("vps_asleep");
      await handleTriage(item(), deps);
      await handleTriage(item({ clerkUserId: "user_B2" }), deps);
      const stop = new AbortController();
      sendMessage.mockImplementationOnce(async () => { stop.abort(); return "delivered"; });
      now = new Date(NOW.getTime() + 11 * 60_000);
      await retryUndeliveredMessages(deps, stop.signal);
      expect(sendMessage).toHaveBeenCalledTimes(3);
      expect(await fixture.db.selectFrom("guardian_cases").select("id").where("retry_after", "is not", null).execute()).toHaveLength(1);
    });

    it("derives the surface from the current phase when the case has none recorded", async () => {
      sendMessage.mockResolvedValueOnce("vps_asleep");
      await handleTriage(item(), deps);
      const { id } = await caseRow();
      await deps.cases.update(id, { surface: null });
      now = new Date(NOW.getTime() + 11 * 60_000);
      await retryUndeliveredMessages(deps);
      expect(sendMessage).toHaveBeenCalledTimes(2);
    });
  });
});

const postgresUrl = process.env.MATRIX_TEST_POSTGRES_URL;

describe.skipIf(!postgresUrl)("message retry claims (real Postgres)", () => {
  let fixture: GuardianTestDb;
  beforeEach(async () => { fixture = await createPostgresGuardianDb(postgresUrl!); });
  afterEach(async () => { await fixture?.destroy(); });

  it("concurrent sweeps claim a due case exactly once", async () => {
    const store = createGuardianStore(fixture.db);
    const cases = createCaseStore(fixture.db);
    const { case: row } = await store.upsertCase({ clerkUserId: "user_A1", dedupKey: "k1", ruleId: "provisioning" });
    await cases.update(row.id, {
      message_status: "vps_asleep", user_message: TEXT,
      retry_after: new Date(NOW.getTime() - 1000), give_up_at: new Date(NOW.getTime() + 3_600_000),
    });
    const claims = await Promise.all(Array.from({ length: 8 }, () => cases.claimDueRetries(NOW, 20)));
    expect(claims.flat().map(claimed => claimed.id)).toEqual([row.id]);
  });

  it("concurrent sweeps claim an unfinished case exactly once and re-lease it", async () => {
    const store = createGuardianStore(fixture.db);
    const cases = createCaseStore(fixture.db);
    const { case: row } = await store.upsertCase({
      clerkUserId: "user_A1", dedupKey: "k1", ruleId: "provisioning",
      retryAfter: new Date(NOW.getTime() - 1000), giveUpAt: new Date(NOW.getTime() + 3_600_000),
    });
    const claims = await Promise.all(Array.from({ length: 8 }, () => cases.claimDueRetries(NOW, 20)));
    expect(claims.flat().map(claimed => claimed.id)).toEqual([row.id]);
    const leased = await fixture.db.selectFrom("guardian_cases").select("retry_after").executeTakeFirstOrThrow();
    expect(new Date(leased.retry_after!).getTime()).toBe(NOW.getTime() + 15 * 60_000);
  });

  it("concurrent sweeps claim a pending Slack case exactly once", async () => {
    const store = createGuardianStore(fixture.db);
    const cases = createCaseStore(fixture.db);
    const { case: row } = await store.upsertCase({ clerkUserId: "user_A1", dedupKey: "k1", ruleId: "provisioning" });
    await cases.update(row.id, {
      slack_report: "report", slack_retry_after: new Date(NOW.getTime() - 1000), slack_give_up_at: new Date(NOW.getTime() + 3_600_000),
    });
    const claims = await Promise.all(Array.from({ length: 8 }, () => cases.claimDueSlackPosts(NOW, 20)));
    expect(claims.flat().map(claimed => claimed.id)).toEqual([row.id]);
  });
});
