import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAccountResume, type PausedAccountOrigin, type AccountRunReceipt } from "../../../packages/gateway/src/agents/account-resume.js";
import { createAccountLimitPauses } from "../../../packages/gateway/src/agents/account-limit-pauses.js";
import { AccountPoolRepository } from "../../../packages/gateway/src/ai-accounts/repository.js";
import { SwitchEventRepository, createAccountSwitcher, createSwitchRoutes } from "../../../packages/gateway/src/ai-accounts/switch-events.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createSessionControl } from "../../../packages/gateway/src/agents/session-control.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const runner: SpawnRunner = {
  async run(input) {
    const ref = { workspaceId: "w1", tabId: `t-${input.name}` };
    input.onStarted?.({ ref, tab: { incarnation: `ti_${"1".repeat(32)}`, name: input.name } });
    return { ref, firstMessage: { sent: true } };
  },
};

// Fault detected (D20 'agents.sessionControl' for WS-15 5.6b Wait): a paused agent never
// resumes at the reset, resumes twice, or an ended session reports that it continued.
describe("agents.sessionControl.continueSession", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let sent: Array<{ tabId: string; text: string }>;
  let clock: number;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    sent = [];
    clock = Date.parse("2026-12-08T07:00:00Z");
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false,
      sendText: async (ref, text) => { sent.push({ tabId: ref.tabId, text }); },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  async function spawn(name: string) {
    return (await services.spawn.spawn(OWNER, { target: "tab", name, harness: "claude", clientRequestId: `req-${name}-0001`, background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
  }

  it("uses the owner route and current pool offer to start the exact paused conversation once", async () => {
    const node = await spawn("older");
    const sibling = await spawn("newer");
    const pool = new AccountPoolRepository(fixture.db);
    const events = new SwitchEventRepository(fixture.db);
    await pool.bootstrap();
    await events.bootstrap();
    const members = [
      { accountRef: "source", label: "Source", provider: "anthropic", kind: "personal_subscription" as const, enabled: true },
      { accountRef: "next", label: "Next", provider: "anthropic", kind: "team_seat" as const, enabled: true },
    ];
    await pool.update({ harness: "claude", onLimit: "switch", autoContinue: false, baseRevision: 0, members });
    const env = { MATRIX_FLAGS: "all" };
    const switcher = createAccountSwitcher({ homePath: "/tmp/unused", pool: async () => pool, events: async () => events, env });
    const [source, target] = (await pool.get("claude")).members;
    const signal = { sessionRef: "session/older", harness: "claude" as const, memberId: source!.id,
      limitEventId: "5ece345d-503b-4ee3-b42e-fd8f8ffe666c", window: "5h" as const, resetsAt: null, model: "fixture-model", observedAt: new Date().toISOString() };
    const observed = { ownerId: OWNER, sessionRef: signal.sessionRef, nodeId: node.id, computerId: node.computerId!,
      workspaceId: node.workspaceId, tabId: node.tabId, incarnation: `ti_${"1".repeat(32)}`, physicalPaneId: "older-pane",
      runId: "older-run", contextRef: "older-conversation", worktreeRef: "shared-worktree" };
    const openPauses = () => createAccountLimitPauses(fixture.db, OWNER, switcher.onLimitSignal);
    expect(await openPauses().recordAtBoundary(signal, { ...observed, ownerId: "other" })).toBeNull();
    expect(await events.recent()).toHaveLength(0);
    const decisionId = await openPauses().recordAtBoundary(signal, observed);
    expect(decisionId).toBeTruthy();
    expect(decisionId).not.toBe(signal.limitEventId);
    expect(await openPauses().recordAtBoundary(signal, observed)).toBe(decisionId);
    expect(await openPauses().recordAtBoundary(signal, { ...observed, contextRef: "sibling-conversation" })).toBeNull();
    expect(await openPauses().getByDecisionId(OWNER, signal.limitEventId)).toBeNull();
    expect(await openPauses().getByDecisionId("other", decisionId!)).toBeNull();
    const recorded = await openPauses().getByDecisionId(OWNER, decisionId!);
    expect(recorded).toMatchObject({ signal, origin: { ...observed, eventId: decisionId } });
    const origin = recorded!.origin;
    const startFresh = vi.fn(async (paused: PausedAccountOrigin, offer: NonNullable<Awaited<ReturnType<typeof switcher.getResumeOffer>>>) =>
      ({ origin: paused, offer, runId: "fresh-run", workspaceId: node.workspaceId, tabId: "new-tab", incarnation: "new-incarnation" }));
    const runtime = { resolvePaused: async () => origin, findStarted: async () => null, startFresh };
    const resume = createAccountResume({ db: fixture.db, ownerId: OWNER, runtime, getResumeOffer: switcher.getResumeOffer,
      readBoundOrigin: async (ownerId, id) => (await openPauses().getByDecisionId(ownerId, id))?.origin ?? null });
    const control = createSessionControl({ services: async () => services, accountResume: () => resume });
    const app = createSwitchRoutes({ events: async () => events, runtimeOwnerId: OWNER, getOwnerId: () => OWNER, env,
      getResumeOffer: switcher.getResumeOffer, resumeExecutor: () => control.resumeOnAccount });
    const post = () => app.request(`/api/ai/accounts/switches/${decisionId}/resume`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(sibling.workspaceId).toBe(node.workspaceId);
    expect(startFresh).toHaveBeenCalledOnce();
    expect(startFresh).toHaveBeenCalledWith(origin, { eventId: decisionId, sessionRef: "session/older", harness: "claude", memberId: target!.id, model: "fixture-model" });
    expect(sent).toEqual([]);
  });

  it("binds concurrent and restarted account resumes to one fresh run and the exact paused pane", async () => {
    const node = await spawn("paused");
    const offer = { eventId: "771555de-3536-4b53-a347-8ed52f8cfca9", sessionRef: node.id, harness: "claude" as const,
      memberId: "18b091fe-afc7-41aa-bddc-c98d38742a89", model: "fixture-model" };
    const origin: PausedAccountOrigin = { ownerId: OWNER, eventId: offer.eventId, sessionRef: offer.sessionRef, nodeId: node.id, computerId: node.computerId!,
      workspaceId: node.workspaceId, tabId: node.tabId, incarnation: `ti_${"1".repeat(32)}`, physicalPaneId: "physical-one",
      runId: "old-run", contextRef: "conversation-one", worktreeRef: "shared-worktree" };
    let receipt: AccountRunReceipt | null = null;
    const recorded = { origin, offer, runId: "new-run", workspaceId: origin.workspaceId, tabId: "new-tab", incarnation: "new-incarnation" };
    let launched!: () => void;
    let unblock!: () => void;
    const launching = new Promise<void>(resolve => { launched = resolve; });
    const hold = new Promise<void>(resolve => { unblock = resolve; });
    const startFresh = vi.fn(async () => {
      launched();
      await hold;
      receipt = recorded;
      throw new Error("transport lost after launch");
    });
    const resolvePaused = vi.fn(async () => origin);
    const runtime = { resolvePaused, startFresh, findStarted: async () => receipt };
    const open = () => createAccountResume({ db: fixture.db, ownerId: OWNER, runtime, getResumeOffer: async () => offer,
      readBoundOrigin: async () => origin });
    expect(createSessionControl({ services: async () => services }).resumeOnAccount).toBeUndefined();
    expect(await open()({ ...offer, model: "different" })).toBe(false);
    resolvePaused.mockResolvedValueOnce({ ...origin, ownerId: "foreign-owner" });
    expect(await open()(offer)).toBe(false);
    resolvePaused.mockResolvedValueOnce({ ...origin, contextRef: "sibling-conversation" });
    expect(await open()(offer)).toBe(false);
    resolvePaused.mockResolvedValueOnce({ ...origin, incarnation: "reused-pane" });
    expect(await open()(offer)).toBe(false);
    expect(startFresh).not.toHaveBeenCalled();
    const first = open()(offer);
    await launching;
    const concurrent = open()(offer);
    unblock();
    expect(await Promise.all([first, concurrent])).toEqual([true, true]);
    expect(startFresh).toHaveBeenCalledTimes(1);
    expect(startFresh).toHaveBeenCalledWith(origin, offer);
    receipt = null;
    expect(await open()(offer)).toBe(true);
    expect(sent).toEqual([]);
    expect((await services.spawn.get(OWNER, node.id)).state).toBe("live");
  });

  it("refuses a receipt identifying the paused run as the replacement", async () => {
    const node = await spawn("same-run");
    const offer = { eventId: "1c72bd17-ee11-41b8-8ba0-6976af3074d1", sessionRef: node.id, harness: "claude" as const,
      memberId: "cfd54c73-f029-4dab-bec3-0347d4759d81", model: "fixture-model" };
    const origin = { ownerId: OWNER, eventId: offer.eventId, sessionRef: node.id, nodeId: node.id, computerId: node.computerId!,
      workspaceId: node.workspaceId, tabId: node.tabId, incarnation: `ti_${"1".repeat(32)}`, physicalPaneId: "pane",
      runId: "old-run", contextRef: "conversation", worktreeRef: "worktree" };
    const invalid = { origin, offer, runId: origin.runId, workspaceId: origin.workspaceId, tabId: origin.tabId, incarnation: origin.incarnation };
    const resume = createAccountResume({ db: fixture.db, ownerId: OWNER, readBoundOrigin: async () => origin, getResumeOffer: async () => offer,
      runtime: { resolvePaused: async () => origin, startFresh: async () => invalid, findStarted: async () => invalid } });
    expect(await resume(offer)).toBe(false);
    expect(await resume(offer)).toBe(false);
    expect(sent).toEqual([]);
  });

  it("types one continue note into a live agent, by node id or terminal ref, once per reason", async () => {
    const node = await spawn("fix-ci");
    const control = createSessionControl({ services: async () => services, now: () => clock });
    expect(await control.continueSession(node.id, "account_reset")).toBe(true);
    expect(await control.continueSession(`terminal:${node.workspaceId}:${node.tabId}`, "account_reset")).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.tabId).toBe(node.tabId);
    expect(sent[0]!.text).toMatch(/limit has reset/i);
    expect(await control.continueSession(node.id, "credit")).toBe(true);
    expect(sent).toHaveLength(2);
    clock += 11 * 60_000;
    expect(await control.continueSession(node.id, "account_reset")).toBe(true);
    expect(sent).toHaveLength(3);
  });

  it("answers false for an ended, unknown or malformed session, and when WS-4 is off", async () => {
    const node = await spawn("done-agent");
    await services.nodes.track(OWNER, { ref: { workspaceId: node.workspaceId, tabId: node.tabId }, state: "finished", exitCode: 0 });
    const control = createSessionControl({ services: async () => services });
    expect(await control.continueSession(node.id, "handoff")).toBe(false);
    expect(await control.continueSession("main:w1:nope:1", "handoff")).toBe(false);
    expect(await control.continueSession("terminal:w1", "handoff")).toBe(false);
    expect(await control.continueSession(node.id, "nonsense" as never)).toBe(false);
    expect(await createSessionControl({ services: async () => null }).continueSession(node.id, "handoff")).toBe(false);
    expect(sent).toHaveLength(0);
  });
});
