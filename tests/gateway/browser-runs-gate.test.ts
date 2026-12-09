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

describe("Greptile on 18310e57eb", () => {
  // Fault: turning agent access off leaves a browsing run free to keep acting.
  it("stops every active run when access is turned off, and the gate refuses after that", async () => {
    await allowComputer();
    const browsing = await start();
    const second = await start();
    const access = await store.access("computer:primary");
    await store.setAccess({ computerId: "computer:primary", state: "denied", mode: access.mode, baseRevision: access.revision });
    expect(await store.get(browsing.runId)).toMatchObject({ state: "stopped", reason: "Agent access turned off", windowId: null });
    expect((await store.get(second.runId)).state).toBe("stopped");
    await expect(life.gateRiskyStep(browsing.runId, { ...submit, riskClass: null })).rejects.toMatchObject({ code: "invalid_action" });
  });

  it("refuses an action on a computer whose access is denied even if the run still looks browsing", async () => {
    await allowComputer();
    const run = await start();
    await db.updateTable("browser_agent_access").set({ state: "denied" }).where("computer_id", "=", "computer:primary").execute();
    await expect(life.gateRiskyStep(run.runId, { ...submit, riskClass: null })).rejects.toMatchObject({ code: "no_access" });
  });

  // Fault: "Before every action" still lets a saved chat grant skip the prompt.
  it("ignores standing grants when the owner chose Before every action", async () => {
    await allowComputer();
    const run = await start();
    const first = await life.gateRiskyStep(run.runId, submit);
    await store.decide(run.runId, first.kind === "wait" ? first.approvalId : "", "allow_in_chat");
    expect(await life.gateRiskyStep(run.runId, submit)).toEqual({ kind: "allow" });
    expect(await life.gateRiskyStep(run.runId, { ...submit, actionDigest: "a9" })).toEqual({ kind: "allow" });
    await store.setMode("every_action");
    expect(await life.gateRiskyStep(run.runId, { ...submit, actionDigest: "a10" })).toMatchObject({ kind: "wait" });
  });

  // Fault: a waiting run falls off the first page behind newer finished runs and loses its Approve and Stop.
  it("lists active runs first, ahead of newer finished ones", async () => {
    await allowComputer();
    const waiting = await start();
    await life.gateRiskyStep(waiting.runId, submit);
    for (let index = 0; index < 4; index += 1) {
      clock = new Date(clock.getTime() + 1000);
      const done = await start();
      await life.finish(done.runId, { result: { summary: `done ${index}`, url: null } });
    }
    const page = await store.list({ limit: 2 });
    expect(page.runs[0]!.runId).toBe(waiting.runId);
    expect(page.nextCursor).toBe("2");
  });

  // Fault: past 100 steps the panel and the result show the oldest steps, not the latest.
  it("returns the newest steps first and pages back with the cursor", async () => {
    await allowComputer();
    const run = await start();
    for (let index = 0; index < 120; index += 1) {
      await life.appendStep(run.runId, { verb: "Read", targetLabel: `page ${index}`, state: "done", riskClass: null, durationMs: 1 });
    }
    const latest = await store.steps(run.runId);
    expect(latest.steps.map((step) => step.seq)).toEqual(Array.from({ length: 100 }, (_, index) => index + 21));
    expect(latest.nextCursor).toBe("21");
    expect((await store.steps(run.runId, latest.nextCursor!)).steps.map((step) => step.seq)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  });
});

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
