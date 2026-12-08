import { afterEach, describe, expect, it, vi } from "vitest";
import { createBotBindingsRepository } from "../../../packages/gateway/src/bots/repositories/bindings.js";
import { createBotRoutinesRepository } from "../../../packages/gateway/src/bots/repositories/routines.js";
import { nextBotRoutineFire } from "../../../packages/gateway/src/bots/routine-schedule.js";
import { createBotRoutineScheduler } from "../../../packages/gateway/src/bots/routine-scheduler.js";
import { createRabbitPauseCheck } from "../../../packages/gateway/src/rabbits/action-gate.js";
import { createRabbitPauseHold, createRabbitPauseReader } from "../../../packages/gateway/src/rabbits/action-policy.js";
import type { BotRoutineProposal } from "../../../packages/contracts/src/bots/routines.js";
import { sql } from "kysely";
import { insertChat } from "../bots/bot-state-support.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const CREATED = "2026-10-18T12:00:00.000Z";
const DUE = "2026-10-18T12:01:00.000Z";
/** After DUE and before LATER: the other owner's routine sorts behind every held one. */
const DUE_AFTER = "2026-10-18T12:02:00.000Z";
const LATER = "2026-10-18T12:02:30.000Z";
const CHAT = "chat_routine1";
const OTHER_CHAT = "chat_routine2";
/** One page of the scheduler's due and claimed scans, and one owner's routine cap. */
const PAGE = 32;
const proposal: BotRoutineProposal = {
  name: "Daily check", prompt: "Summarize the saved test fixture", schedule: { kind: "interval", everyMs: 60_000 },
  selection: { instanceId: "matrix_chatgpt_plan", model: "gpt-test" }, authorizedEffects: ["read"],
};

/** A real rabbit with one due routine, the real routines repository, and the scheduler reading pause from the profile. */
async function setup(options: { rabbitsOn?: boolean; authorize?: () => Promise<boolean>; beforeDispatch?: () => Promise<void> } = {}) {
  const h = harness = await createRabbitHarness();
  const pixel = await h.createAgent(OWNER, "Pixel", 1);
  await insertChat(h.db, CHAT);
  await createBotBindingsRepository(h.db).bindDirect({ ownerId: OWNER, botId: pixel.id, chatId: CHAT, now: CREATED });
  const enabled = async () => options.rabbitsOn ?? true;
  const hold = createRabbitPauseHold({ enabled });
  const repository = createBotRoutinesRepository(h.db, { pause: hold });
  const routine = await repository.create({ ownerId: OWNER, botId: pixel.id, chatId: CHAT, proposal, nextFireAt: DUE, now: CREATED });
  const run = vi.fn(async (_routine: { ownerId: string; routineId: string }) => ({ status: "accepted" as const }));
  const scheduler = createBotRoutineScheduler({
    // `beforeDispatch` stands in for the time the dispatch transaction spends waiting for its own locks.
    repository: { ...repository, dispatch: async (input) => { await options.beforeDispatch?.(); return repository.dispatch(input); } },
    authorize: options.authorize ?? (async () => true), run, now: () => new Date(LATER),
    paused: createRabbitPauseCheck({ enabled, paused: createRabbitPauseReader(h.db, () => new Date(LATER)) }),
  });
  const post = async (action: "pause" | "resume") => {
    const current = await (await h.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    const response = await h.request(`/api/rabbits/${pixel.id}/${action}`, { method: "POST",
      body: JSON.stringify({ baseRevision: current.profile.revision }), headers: { "content-type": "application/json" } });
    expect(response.status).toBe(200);
  };
  return { h, pixel, hold, repository, routine, run, scheduler, pause: () => post("pause"), resume: () => post("resume") };
}

/** Fills the paused rabbit's owner up to the routine cap, and gives another owner one routine that is due later. */
async function crowd(context: Awaited<ReturnType<typeof setup>>) {
  const { h, pixel, repository, routine } = context;
  const held = [routine];
  while (held.length < PAGE) held.push(await repository.create({ ownerId: OWNER, botId: pixel.id, chatId: CHAT, proposal, nextFireAt: DUE, now: CREATED }));
  const scout = await h.createAgent(OTHER, "Scout", 2);
  await insertChat(h.db, OTHER_CHAT, OTHER);
  await createBotBindingsRepository(h.db).bindDirect({ ownerId: OTHER, botId: scout.id, chatId: OTHER_CHAT, now: CREATED });
  const other = await repository.create({ ownerId: OTHER, botId: scout.id, chatId: OTHER_CHAT, proposal, nextFireAt: DUE_AFTER, now: CREATED });
  return { held, other };
}

describe("a paused rabbit's scheduled routine (FR-35)", () => {
  it("stays due while the rabbit is paused, and that occurrence runs once after resume", async () => {
    const { repository, routine, run, scheduler, pause, resume } = await setup();
    await pause();
    await scheduler.tick();
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toEqual([]);
    expect((await repository.get(OWNER, routine.routineId))?.nextFireAt).toBe(DUE);

    await resume();
    await scheduler.tick();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "dispatched", attempts: 1 }]);
    expect((await repository.get(OWNER, routine.routineId))?.nextFireAt).toBe(nextBotRoutineFire(proposal.schedule, LATER));
  });

  it("keeps an occurrence claimed just before the pause, and dispatches it after resume", async () => {
    const { repository, routine, run, scheduler, pause, resume } = await setup();
    await repository.claim({ ownerId: OWNER, routineId: routine.routineId, scheduledFor: DUE, nextFireAt: nextBotRoutineFire(proposal.schedule, LATER), now: LATER });
    await pause();
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "claimed", attempts: 0, failureCode: null }]);

    await resume();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "dispatched", attempts: 1 }]);
  });

  it("keeps an occurrence claimed when the pause lands while its authorization is pending, and dispatches it after resume", async () => {
    let whileAuthorizing: (() => Promise<void>) | undefined;
    const { repository, routine, run, scheduler, pause, resume } = await setup({
      authorize: async () => { await whileAuthorizing?.(); return true; },
    });
    whileAuthorizing = pause;
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "claimed", attempts: 0, failureCode: null }]);

    whileAuthorizing = undefined;
    await resume();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "dispatched", attempts: 1 }]);
  });

  it("keeps an occurrence claimed when the pause commits after the scheduler's last pause read, while the dispatch still waits", async () => {
    let whileDispatchWaits: (() => Promise<void>) | undefined;
    const { repository, routine, run, scheduler, pause, resume } = await setup({ beforeDispatch: async () => { await whileDispatchWaits?.(); } });
    whileDispatchWaits = pause;
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "claimed", attempts: 0, failureCode: null }]);

    whileDispatchWaits = undefined;
    await resume();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "dispatched", attempts: 1 }]);
  });

  it("holds the rabbit's profile row locked until the dispatch transaction ends, so a pause write waits for it", async () => {
    const { h, pixel, hold, repository, routine } = await setup();
    // A profile read creates the rabbit's row.
    expect((await h.request(`/api/rabbits/${pixel.id}/profile`)).status).toBe(200);
    const fire = await repository.claim({ ownerId: OWNER, routineId: routine.routineId, scheduledFor: DUE, nextFireAt: nextBotRoutineFire(proposal.schedule, LATER), now: LATER });
    await h.db.transaction().execute(async (tx) => {
      const dispatched = await createBotRoutinesRepository(tx, { pause: hold }).dispatch({ ownerId: OWNER, fireId: fire!.fireId, now: LATER });
      expect(dispatched).toMatchObject({ status: "dispatched", attempts: 1 });
      // PGlite has one session, so no second writer can be made to wait; the row lock itself is read instead: a row
      // this transaction locked carries its transaction id in xmax, and an unlocked one carries 0.
      const row = (await sql<{ locked: boolean }>`
        SELECT xmax::text = (txid_current() % 4294967296)::text AS locked FROM rabbit_profiles
        WHERE owner_id = ${OWNER} AND rabbit_id = ${pixel.id}`.execute(tx)).rows[0]!;
      expect(row.locked).toBe(true);
    });
  });

  it("does not let a paused rabbit's held routines fill the due page: another owner's due routine still runs", async () => {
    const context = await setup();
    const { held, other } = await crowd(context);
    const { repository, run, scheduler, pause } = context;
    await pause();
    await scheduler.tick();
    await scheduler.tick();
    expect(run.mock.calls.map(([routine]) => routine.routineId)).toEqual([other.routineId]);
    expect(await repository.fires(OTHER, other.routineId)).toMatchObject([{ scheduledFor: DUE_AFTER, status: "dispatched", attempts: 1 }]);
    // Every held occurrence is still there for the resume.
    for (const routine of held) {
      expect(await repository.fires(OWNER, routine.routineId)).toEqual([]);
      expect((await repository.get(OWNER, routine.routineId))?.nextFireAt).toBe(DUE);
    }
  });

  it("does not let a paused rabbit's held claimed occurrences fill the dispatch page: another owner's occurrence still runs", async () => {
    const context = await setup();
    const { held, other } = await crowd(context);
    const { repository, run, scheduler, pause, resume } = context;
    // Claimed just before the pause, and before the other owner's occurrence, so they sort ahead of it.
    for (const routine of held) {
      await repository.claim({ ownerId: OWNER, routineId: routine.routineId, scheduledFor: DUE, nextFireAt: nextBotRoutineFire(proposal.schedule, DUE_AFTER), now: DUE_AFTER });
    }
    await pause();
    await scheduler.tick();
    expect(run.mock.calls.map(([routine]) => routine.routineId)).toEqual([other.routineId]);
    expect(await repository.fires(OTHER, other.routineId)).toMatchObject([{ scheduledFor: DUE_AFTER, status: "dispatched", attempts: 1 }]);
    for (const routine of held) expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ status: "claimed", attempts: 0 }]);

    await resume();
    await scheduler.tick();
    expect(run).toHaveBeenCalledTimes(1 + PAGE);
  });

  it("holds nothing while rabbits are off", async () => {
    const { run, scheduler, pause } = await setup({ rabbitsOn: false });
    await pause();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
  });
});
