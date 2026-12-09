import { Kysely, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrowserActor } from "@matrix-os/contracts/browser-runs";
import { BrowserRunLifecycle } from "../../packages/gateway/src/browser-runs/run-lifecycle.js";
import { BrowserRunsError, BrowserRunsStore, type RiskyStepInput } from "../../packages/gateway/src/browser-runs/store.js";

const chatActor: BrowserActor = { kind: "chat_agent", chatId: "chat_1", turnId: "turn_1", harness: "codex" };
const routineActor: BrowserActor = { kind: "rabbit", rabbitId: "ledger", routineId: "monthly", routineRevision: 3 };
const submit: RiskyStepInput = {
  riskClass: "submit", title: "codex wants to submit a form", why: "sends the booking form", origin: "united.com", lastStep: "Submit booking form · united.com", actionDigest: "submit-1",
};

let pglite: InstanceType<typeof KyselyPGlite>;
let db: Kysely<any>;
let clock: Date;
let store: BrowserRunsStore;
let life: BrowserRunLifecycle;

beforeEach(async () => {
  pglite = await KyselyPGlite.create();
  db = new Kysely<any>({ dialect: pglite.dialect });
  clock = new Date("2026-12-09T10:00:00.000Z");
  store = new BrowserRunsStore(db, () => clock);
  life = new BrowserRunLifecycle(db, store, () => clock);
  await store.bootstrap();
  await store.upsertComputer({ computerId: "computer:primary", computerName: "Main computer", computerKind: "Starter", windowCap: 2 });
});

afterEach(async () => {
  await db.destroy();
});

async function allow(computerId = "computer:primary") {
  const access = await store.access(computerId);
  return store.setAccess({ computerId, state: "allowed", mode: "risky", baseRevision: access.revision });
}

async function browsingRun(actor: BrowserActor = chatActor) {
  await allow();
  return life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor, actorLabel: "codex", title: "Browsing united.com", interactive: actor.kind !== "rabbit" });
}

describe("BrowserRunsStore · first use, queue and windows", () => {
  it("parks a run in first_use until the owner answers, then Allow leases a window", async () => {
    const run = await life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: chatActor, actorLabel: "pi", title: "Compare plans", interactive: true });
    expect(run.state).toBe("first_use");
    await allow();
    expect((await store.get(run.runId)).state).toBe("browsing");
  });

  // Fault: an agent browses on a computer the owner blocked.
  it("refuses new runs on a denied computer and stops its first-use runs", async () => {
    const run = await life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: chatActor, actorLabel: "pi", title: "x", interactive: true });
    await store.setAccess({ computerId: "computer:primary", state: "denied", mode: "risky", baseRevision: (await store.access("computer:primary")).revision });
    expect((await store.get(run.runId)).state).toBe("stopped");
    await expect(life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: chatActor, actorLabel: "pi", title: "x", interactive: true }))
      .rejects.toMatchObject({ code: "no_access" });
  });

  it("queues past the window cap and promotes interactive runs first when a window frees", async () => {
    const a = await browsingRun();
    await browsingRun();
    const unattended = await life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: routineActor, actorLabel: "Ledger", title: "r", interactive: false });
    clock = new Date(clock.getTime() + 1000);
    const interactive = await life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: chatActor, actorLabel: "codex", title: "c", interactive: true });
    expect(unattended.state).toBe("queued");
    expect(unattended.queue).toEqual({ position: 1, busyWindows: 2, totalWindows: 2 });
    // Interactive goes ahead, and positions are derived from the current order.
    expect((await store.get(interactive.runId)).queue?.position).toBe(1);
    expect((await store.get(unattended.runId)).queue?.position).toBe(2);
    await store.stop(a.runId, (await store.get(a.runId)).revision);
    expect((await store.get(interactive.runId)).state).toBe("browsing");
    expect((await store.get(unattended.runId))).toMatchObject({ state: "queued", queue: { position: 1 } });
    expect((await store.listAccess()).computers[0]).toMatchObject({ windowsInUse: 2, queued: 1, computerKind: "Starter" });
  });

  // Fault: an expired hold or a finished run leaves the window idle while runs wait.
  it("hands a window to the queue when a hold expires or a run finishes", async () => {
    const first = await browsingRun();
    const second = await browsingRun();
    const waiting = await life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: chatActor, actorLabel: "codex", title: "w", interactive: true });
    clock = new Date(clock.getTime() + 1000);
    const later = await life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: chatActor, actorLabel: "codex", title: "l", interactive: true });
    await life.gateRiskyStep(first.runId, submit);
    clock = new Date(clock.getTime() + 6 * 60_000);
    await store.sweep();
    expect((await store.get(waiting.runId)).state).toBe("browsing");
    await life.finish(second.runId, { failed: "Page did not load" });
    expect((await store.get(later.runId)).state).toBe("browsing");
  });

  // Fault: first-use runs skip the queue cap, then Allow makes the access list unreadable.
  it("caps waiting runs at 32 per computer, first use included", async () => {
    for (let index = 0; index < 32; index += 1) {
      await life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: chatActor, actorLabel: "pi", title: `t${index}`, interactive: true });
    }
    await expect(life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: chatActor, actorLabel: "pi", title: "x", interactive: true }))
      .rejects.toMatchObject({ code: "rate_limited" });
    await allow();
    expect((await store.listAccess()).computers[0]).toMatchObject({ windowsInUse: 2, queued: 30 });
  });

  // Fault: the 501st step throws but the run keeps its window forever.
  it("fails the run and frees its window at the step cap", async () => {
    const run = await browsingRun();
    await sql`UPDATE browser_runs SET step_count = 500 WHERE run_id = ${run.runId}`.execute(db);
    await expect(life.appendStep(run.runId, { verb: "Click", targetLabel: "x", state: "done", riskClass: null, durationMs: 1 })).rejects.toMatchObject({ code: "rate_limited" });
    expect(await store.get(run.runId)).toMatchObject({ state: "failed", windowId: null, reason: "Stopped at 500 steps" });
  });
});

describe("BrowserRunsStore · risky steps fail closed", () => {
  it("pauses on a submit, and Approve for this chat lets the same class on the same site through later", async () => {
    const run = await browsingRun();
    expect(await life.gateRiskyStep(run.runId, submit)).toMatchObject({ kind: "wait" });
    const waiting = await store.get(run.runId);
    expect(waiting).toMatchObject({ state: "waiting_approval", phase: "paused", lastStep: "Submit booking form · united.com" });
    const decided = await store.decide(run.runId, waiting.approval!.approvalId, "allow_in_chat");
    expect(decided.state).toBe("browsing");
    expect(await life.gateRiskyStep(run.runId, submit)).toEqual({ kind: "allow" });
    // Fault: a chat grant for one site leaks to another.
    expect(await life.gateRiskyStep(run.runId, { ...submit, origin: "evil.example" })).toMatchObject({ kind: "wait" });
  });

  // Fault: one tap authorizes every later purchase in the chat.
  it("refuses a chat-wide grant for a purchase, and never lets a grant cover a purchase", async () => {
    const run = await browsingRun();
    await life.gateRiskyStep(run.runId, { ...submit, riskClass: "purchase", amountMinor: 41230, currency: "USD", title: "Pay $412.30", actionDigest: "pay-1" });
    const approvalId = (await store.get(run.runId)).approval!.approvalId;
    await expect(store.decide(run.runId, approvalId, "allow_in_chat")).rejects.toMatchObject({ code: "invalid_action" });
    expect((await store.get(run.runId)).approval?.amountMinor).toBe(41230);
    await store.decide(run.runId, approvalId, "allow_once");
    expect(await life.gateRiskyStep(run.runId, { ...submit, riskClass: "purchase", amountMinor: 100, currency: "USD", title: "Pay $1", actionDigest: "pay-2" })).toMatchObject({ kind: "wait" });
  });

  // Fault: approving a 2FA step lets the agent type the code.
  it("treats sign-in and credentials as a hand-off that only the owner can complete", async () => {
    const run = await browsingRun();
    expect(await life.gateRiskyStep(run.runId, { ...submit, riskClass: "credentials", title: "Enter 2FA code" })).toMatchObject({ kind: "wait" });
    const handoff = await store.get(run.runId);
    expect(handoff.state).toBe("handoff");
    await expect(store.decide(run.runId, handoff.approval!.approvalId, "allow_once")).rejects.toMatchObject({ code: "invalid_action" });
    const owner = await store.takeControl(run.runId, handoff.revision);
    expect(owner).toMatchObject({ state: "owner_control", phase: "human" });
    expect(owner.controlSince).toBe(clock.toISOString());
    expect((await store.handBack(run.runId, owner.revision))).toMatchObject({ state: "browsing", approval: null });
  });

  it("rejects a stale or expired approval, and the sweep expires the hold", async () => {
    const run = await browsingRun();
    await life.gateRiskyStep(run.runId, submit);
    const waiting = await store.get(run.runId);
    await expect(store.decide(run.runId, "apr_other", "allow_once")).rejects.toMatchObject({ code: "stale_approval" });
    clock = new Date(clock.getTime() + 6 * 60_000);
    await expect(store.decide(run.runId, waiting.approval!.approvalId, "allow_once")).rejects.toMatchObject({ code: "stale_approval" });
    expect(await store.sweep()).toBe(1);
    expect(await store.get(run.runId)).toMatchObject({ state: "expired", reason: "Waited 5 min for you" });
  });

  it("matches a routine pre-approval only for its exact origin, class, revision and amount cap", async () => {
    await db.insertInto("browser_routine_preapprovals").values({
      id: "pre_1", rabbit_id: "ledger", rabbit_name: "Ledger", routine_id: "monthly", routine_name: "Monthly expenses", routine_revision: 3,
      origin: "concur.com", action_class: "submit", max_amount_minor: null, currency: null, created_at: clock, revoked_at: null,
    }).execute();
    const run = await browsingRun(routineActor);
    expect(await life.gateRiskyStep(run.runId, { ...submit, origin: "concur.com" })).toEqual({ kind: "allow" });
    expect(await life.gateRiskyStep(run.runId, { ...submit, origin: "evil.concur.com" })).toMatchObject({ kind: "wait" });
    expect((await store.get(run.runId)).approval?.expiresAt).toBe(new Date(clock.getTime() + 30 * 60_000).toISOString());
    expect((await store.listPreapprovals()).groups).toHaveLength(1);
    expect((await store.revokePreapprovals("ledger", "monthly")).groups).toEqual([]);
  });
});

describe("BrowserRunsStore · revision-checked owner writes and steps", () => {
  // Fault: a stale screen stops a run that has already moved on.
  it("refuses writes against an old revision with conflict, and wrong-state writes with invalid_action", async () => {
    const run = await browsingRun();
    await life.appendStep(run.runId, { verb: "Click", targetLabel: "“Find flights”", state: "done", riskClass: null, durationMs: 1400 }, "https://united.com/");
    await expect(store.stop(run.runId, run.revision)).rejects.toMatchObject({ code: "conflict" });
    const current = await store.get(run.runId);
    await expect(store.handBack(run.runId, current.revision)).rejects.toMatchObject({ code: "invalid_action" });
    expect(current).toMatchObject({ stepCount: 1, lastStep: "Step 1 · click “Find flights”", url: "https://united.com/" });
    expect((await store.stop(run.runId, current.revision)).state).toBe("stopped");
    await expect(life.appendStep(run.runId, { verb: "Click", targetLabel: "x", state: "done", riskClass: null, durationMs: 1 })).rejects.toBeInstanceOf(BrowserRunsError);
  });

  it("pages steps and runs with cursors and finishes with a result", async () => {
    const run = await browsingRun();
    for (let index = 0; index < 3; index += 1) {
      await life.appendStep(run.runId, { verb: "Read", targetLabel: `page ${index}`, state: "done", riskClass: null, durationMs: 100 });
    }
    expect((await store.steps(run.runId)).steps.map((step) => step.seq)).toEqual([1, 2, 3]);
    // The cursor pages back to older steps (the first page is the newest).
    expect((await store.steps(run.runId, "2")).steps.map((step) => step.seq)).toEqual([1]);
    const done = await life.finish(run.runId, { result: { summary: "Held", url: null, touched: [{ origin: "united.com", did: "submitted 1 form" }] } });
    expect(done).toMatchObject({ state: "done", phase: "idle", windowId: null });
    expect((await store.list({ chatId: "chat_1", limit: 10 })).runs.map((r) => r.runId)).toEqual([run.runId]);
    expect((await store.list({ chatId: "chat_other", limit: 10 })).runs).toEqual([]);
  });

  // Fault: the chat grant table collides with the existing supervised-approval `browser_chat_grants`.
  it("keeps its grants apart from the existing chat approval tables", async () => {
    await sql`CREATE TABLE browser_chat_grants (id UUID PRIMARY KEY, owner_id TEXT NOT NULL, chat_id TEXT NOT NULL UNIQUE)`.execute(db);
    const run = await browsingRun();
    await life.gateRiskyStep(run.runId, submit);
    await store.decide(run.runId, (await store.get(run.runId)).approval!.approvalId, "allow_in_chat");
    expect(await life.gateRiskyStep(run.runId, submit)).toEqual({ kind: "allow" });
  });

  it("sets one approval mode on every computer", async () => {
    await store.upsertComputer({ computerId: "computer:build", computerName: "build-server", windowCap: 4 });
    expect((await store.setMode("every_action")).computers.map((row) => row.mode)).toEqual(["every_action", "every_action"]);
  });

  // Fault: on a fresh database "Before every action" snaps back, and new computers start in the other mode.
  it("keeps the chosen mode with no computers yet and gives it to computers added later", async () => {
    await db.deleteFrom("browser_agent_access").execute();
    expect((await store.setMode("every_action")).mode).toBe("every_action");
    await store.upsertComputer({ computerId: "computer:new", computerName: "new", windowCap: 1 });
    expect((await store.access("computer:new")).mode).toBe("every_action");
    expect((await store.listAccess()).mode).toBe("every_action");
  });
});
