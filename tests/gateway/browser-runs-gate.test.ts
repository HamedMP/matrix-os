import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrowserActor } from "@matrix-os/contracts/browser-runs";
import { BrowserRunLifecycle } from "../../packages/gateway/src/browser-runs/run-lifecycle.js";
import { BrowserRunsStore, type RiskyStepInput } from "../../packages/gateway/src/browser-runs/store.js";

/** The broker side of section 84's gate (requests/ws9-cloud84-risky-step-gate.md). */
const chatActor: BrowserActor = { kind: "chat_agent", chatId: "chat_1", turnId: "turn_1", harness: "codex" };
const submit: RiskyStepInput = {
  riskClass: "submit", title: "codex wants to submit a form", why: null, origin: "united.com", lastStep: "Submit booking form · united.com", actionDigest: "a1",
};
const fast = { timeoutMs: 50, pollMs: 10 };

let db: Kysely<any>;
let clock: Date;
let store: BrowserRunsStore;
let life: BrowserRunLifecycle;

beforeEach(async () => {
  const pglite = await KyselyPGlite.create();
  db = new Kysely<any>({ dialect: pglite.dialect });
  clock = new Date("2026-12-09T10:00:00.000Z");
  store = new BrowserRunsStore(db, () => clock);
  life = new BrowserRunLifecycle(db, store, () => clock);
  await store.bootstrap();
  await store.upsertComputer({ computerId: "computer:primary", computerName: "Main computer", windowCap: 2 });
});

afterEach(async () => {
  await db.destroy();
});

async function start() {
  return life.startRun({ computerId: "computer:primary", computerName: "Main computer", actor: chatActor, actorLabel: "codex", title: "Browsing united.com", interactive: true });
}

async function allowComputer() {
  const access = await store.access("computer:primary");
  await store.setAccess({ computerId: "computer:primary", state: "allowed", mode: access.mode, baseRevision: access.revision });
}

describe("first use (84.8)", () => {
  // Fault: the broker acts before the owner answered first use.
  it("waits a bounded time for the owner's answer, then says it is still waiting", async () => {
    const run = await start();
    expect(await life.awaitBrowsing(run.runId, fast)).toEqual({ kind: "pending" });
    await allowComputer();
    expect(await life.awaitBrowsing(run.runId, fast)).toEqual({ kind: "browsing" });
  });

  it("stops for good when the owner says Not now", async () => {
    const run = await start();
    await store.setAccess({ computerId: "computer:primary", state: "denied", mode: "risky", baseRevision: 0 });
    expect(await life.awaitBrowsing(run.runId, fast)).toEqual({ kind: "stopped" });
  });
});

describe("the risky-step gate", () => {
  // Fault: a retry of the same action raises a second approval card.
  it("returns the same pending approval when the agent retries the same action", async () => {
    await allowComputer();
    const run = await start();
    const first = await life.gateRiskyStep(run.runId, submit);
    expect(first).toMatchObject({ kind: "wait" });
    expect(await life.gateRiskyStep(run.runId, submit)).toEqual(first);
    // Fault: a different action slips past while one is pending.
    await expect(life.gateRiskyStep(run.runId, { ...submit, actionDigest: "a2" })).rejects.toMatchObject({ code: "invalid_action" });
  });

  // Fault: "Approve" once authorizes the action twice, or a different action.
  it("consumes an Approve exactly once, for that action only", async () => {
    await allowComputer();
    const run = await start();
    const wait = await life.gateRiskyStep(run.runId, submit);
    const approvalId = wait.kind === "wait" ? wait.approvalId : "";
    expect(await life.awaitDecision(run.runId, approvalId, fast)).toEqual({ kind: "pending" });
    await store.decide(run.runId, approvalId, "allow_once");
    expect(await life.awaitDecision(run.runId, approvalId, fast)).toEqual({ kind: "allow" });
    expect(await life.gateRiskyStep(run.runId, submit)).toMatchObject({ kind: "wait" });
  });

  it("lets a retry after the owner answered pick the answer up once", async () => {
    await allowComputer();
    const run = await start();
    const wait = await life.gateRiskyStep(run.runId, submit);
    await store.decide(run.runId, wait.kind === "wait" ? wait.approvalId : "", "allow_once");
    expect(await life.gateRiskyStep(run.runId, submit)).toEqual({ kind: "allow" });
    expect(await life.gateRiskyStep(run.runId, submit)).toMatchObject({ kind: "wait" });
  });

  it("tells the broker the owner said Not now, cancelled, took control or let it expire", async () => {
    await allowComputer();
    const run = await start();
    const wait = await life.gateRiskyStep(run.runId, submit);
    const approvalId = wait.kind === "wait" ? wait.approvalId : "";
    await store.decide(run.runId, approvalId, "not_now");
    expect(await life.awaitDecision(run.runId, approvalId, fast)).toEqual({ kind: "denied" });

    const second = await life.gateRiskyStep(run.runId, { ...submit, actionDigest: "a3" });
    const secondId = second.kind === "wait" ? second.approvalId : "";
    await store.takeControl(run.runId, (await store.get(run.runId)).revision);
    expect(await life.awaitDecision(run.runId, secondId, fast)).toEqual({ kind: "owner_control" });
    await store.handBack(run.runId, (await store.get(run.runId)).revision);
    expect(await life.awaitDecision(run.runId, secondId, fast)).toEqual({ kind: "handed_back" });

    const third = await life.gateRiskyStep(run.runId, { ...submit, actionDigest: "a4" });
    clock = new Date(clock.getTime() + 6 * 60_000);
    await store.sweep();
    expect(await life.awaitDecision(run.runId, third.kind === "wait" ? third.approvalId : "", fast)).toEqual({ kind: "stopped" });
  });

  // Fault: the owner approves, then stops or takes over, and the agent still performs the step.
  it("voids an unused Approve when the owner takes control or stops the run", async () => {
    await allowComputer();
    const run = await start();
    const wait = await life.gateRiskyStep(run.runId, submit);
    const approvalId = wait.kind === "wait" ? wait.approvalId : "";
    await store.decide(run.runId, approvalId, "allow_once");
    await store.takeControl(run.runId, (await store.get(run.runId)).revision);
    expect(await life.awaitDecision(run.runId, approvalId, fast)).toEqual({ kind: "owner_control" });
    await store.handBack(run.runId, (await store.get(run.runId)).revision);
    expect(await life.gateRiskyStep(run.runId, submit)).toMatchObject({ kind: "wait" });

    const next = await life.gateRiskyStep(run.runId, submit);
    const nextId = next.kind === "wait" ? next.approvalId : "";
    await store.decide(run.runId, nextId, "allow_once");
    await store.stop(run.runId, (await store.get(run.runId)).revision);
    expect(await life.awaitDecision(run.runId, nextId, fast)).toEqual({ kind: "stopped" });
  });

  // Fault: "Before every action" lets unclassified actions run without asking.
  it("asks for unclassified actions only when the owner chose Before every action", async () => {
    await allowComputer();
    const run = await start();
    expect(await life.gateRiskyStep(run.runId, { ...submit, riskClass: null })).toEqual({ kind: "allow" });
    await store.setMode("every_action");
    expect(await life.gateRiskyStep(run.runId, { ...submit, riskClass: null, actionDigest: "a5" })).toMatchObject({ kind: "wait" });
    const pending = (await store.get(run.runId)).approval!;
    expect(pending.riskClass).toBe("unknown");
  });
});
