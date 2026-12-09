import { afterEach, describe, expect, it, vi } from "vitest";
import { createBotBindingsRepository } from "../../../packages/gateway/src/bots/repositories/bindings.js";
import { createBotRoutinesRepository } from "../../../packages/gateway/src/bots/repositories/routines.js";
import { nextBotRoutineFire } from "../../../packages/gateway/src/bots/routine-schedule.js";
import { createBotRoutineScheduler } from "../../../packages/gateway/src/bots/routine-scheduler.js";
import { createRabbitPauseCheck } from "../../../packages/gateway/src/rabbits/action-gate.js";
import { createRabbitPauseHold, createRabbitPauseReader, createRabbitRoutineHoldReader } from "../../../packages/gateway/src/rabbits/action-policy.js";
import { RABBIT_MIGRATIONS, runRabbitMigrations } from "../../../packages/gateway/src/rabbits/migrations.js";
import type { BotRoutineProposal } from "../../../packages/contracts/src/bots/routines.js";
import { sql } from "kysely";
import { insertChat } from "../bots/bot-state-support.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

// Stockholm is UTC+2 in October. 2026-10-18 is a Sunday, 2026-10-19 a Monday.
const CREATED = "2026-10-18T12:00:00.000Z";
const DUE = "2026-10-18T12:01:00.000Z";
/** Sunday 14:02 in Stockholm: outside weekday hours. */
const SUNDAY = "2026-10-18T12:02:30.000Z";
/** Monday 08:59 in Stockholm: one minute before the hours open. */
const MONDAY_EARLY = "2026-10-19T06:59:00.000Z";
/** Monday 09:00 in Stockholm: the first minute inside the hours. */
const MONDAY_OPEN = "2026-10-19T07:00:00.000Z";
/** Monday 18:00 in Stockholm: the hours have just ended. */
const MONDAY_CLOSED = "2026-10-19T16:00:00.000Z";
const CHAT = "chat_routine1";
const OTHER_CHAT = "chat_routine2";
const PAGE = 32;
const weekdays = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz: "Europe/Stockholm" };
const proposal: BotRoutineProposal = {
  name: "Daily check", prompt: "Summarize the saved test fixture", schedule: { kind: "interval", everyMs: 60_000 },
  selection: { instanceId: "matrix_chatgpt_plan", model: "gpt-test" }, authorizedEffects: ["read"],
};

/**
 * A real rabbit with one due routine, the real routines repository, and the scheduler wired as the gateway wires it:
 * the hold reader before a claim, and the hold inside the repository's scans and dispatch. `clock.at` is the time
 * every one of them reads.
 */
async function setup(options: { rabbitsOn?: boolean; created?: string; due?: string; beforeDispatch?: () => Promise<void>;
  migrate?: (db: import("kysely").Kysely<unknown>) => Promise<unknown> } = {}) {
  const h = harness = await createRabbitHarness(options.migrate ? { migrate: options.migrate } : {});
  const created = options.created ?? CREATED;
  const due = options.due ?? DUE;
  const clock = { at: SUNDAY };
  const now = () => new Date(clock.at);
  const pixel = await h.createAgent(OWNER, "Pixel", 1);
  await insertChat(h.db, CHAT);
  await createBotBindingsRepository(h.db).bindDirect({ ownerId: OWNER, botId: pixel.id, chatId: CHAT, now: created });
  const enabled = async () => options.rabbitsOn ?? true;
  const hold = createRabbitPauseHold({ enabled });
  const repository = createBotRoutinesRepository(h.db, { pause: hold });
  const routine = await repository.create({ ownerId: OWNER, botId: pixel.id, chatId: CHAT, proposal, nextFireAt: due, now: created });
  const run = vi.fn(async (_routine: { ownerId: string; routineId: string }) => ({ status: "accepted" as const }));
  const scheduler = createBotRoutineScheduler({
    repository: { ...repository, dispatch: async (input) => { await options.beforeDispatch?.(); return repository.dispatch(input); } },
    authorize: async () => true, run, now,
    paused: createRabbitPauseCheck({ enabled, paused: createRabbitRoutineHoldReader(h.db, now) }),
  });
  const setHours = async (workHours: typeof weekdays | null) => {
    const current = await (await h.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    const response = await h.request(`/api/rabbits/${pixel.id}`, { method: "PATCH",
      body: JSON.stringify({ baseRevision: current.profile.revision, workHours }), headers: { "content-type": "application/json" } });
    expect(response.status).toBe(200);
  };
  return { h, pixel, clock, now, enabled, hold, repository, routine, run, scheduler, setHours, due };
}

describe("a rabbit's routine outside its working hours", () => {
  it("stays due, unclaimed and not missed, and that occurrence runs once at the first pass inside the hours", async () => {
    const { repository, routine, run, scheduler, setHours, clock } = await setup();
    await setHours(weekdays);
    for (const at of [SUNDAY, MONDAY_EARLY]) {
      clock.at = at;
      await scheduler.tick();
      await scheduler.tick();
      expect(run).not.toHaveBeenCalled();
      expect(await repository.fires(OWNER, routine.routineId)).toEqual([]);
      expect(await repository.get(OWNER, routine.routineId)).toMatchObject({ nextFireAt: DUE, status: "active" });
    }

    clock.at = MONDAY_OPEN;
    await scheduler.tick();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
    // The one held occurrence, not one per missed minute: claiming moved the routine to its next future time.
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "dispatched", attempts: 1 }]);
    expect((await repository.get(OWNER, routine.routineId))?.nextFireAt).toBe(nextBotRoutineFire(proposal.schedule, MONDAY_OPEN));
  });

  it("is held again from the minute the hours end", async () => {
    const { repository, routine, run, scheduler, setHours, clock } = await setup();
    await setHours(weekdays);
    clock.at = MONDAY_CLOSED;
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toEqual([]);
  });

  it("follows the zone across a daylight-saving change, not a fixed offset", async () => {
    // Stockholm moves from UTC+1 to UTC+2 at 01:00 UTC on Sunday 2026-03-29: local 02:00 becomes 03:00.
    const { repository, routine, run, scheduler, setHours, clock, due } = await setup({ created: "2026-03-28T22:00:00.000Z", due: "2026-03-28T22:01:00.000Z" });
    await setHours({ days: [0], start: "03:00", end: "04:00", tz: "Europe/Stockholm" });
    // 01:30 local, still winter time.
    clock.at = "2026-03-29T00:30:00.000Z";
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toEqual([]);
    // One hour later is 03:30 local in summer time (02:30 at the old offset would still be outside).
    clock.at = "2026-03-29T01:30:00.000Z";
    await scheduler.tick();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: due, status: "dispatched", attempts: 1 }]);
  });

  it("keeps an occurrence claimed while the hours were open, and dispatches it when they open again", async () => {
    const { repository, routine, run, scheduler, setHours, clock } = await setup();
    await repository.claim({ ownerId: OWNER, routineId: routine.routineId, scheduledFor: DUE, nextFireAt: nextBotRoutineFire(proposal.schedule, SUNDAY), now: SUNDAY });
    await setHours(weekdays);
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "claimed", attempts: 0, failureCode: null }]);

    clock.at = MONDAY_OPEN;
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "dispatched", attempts: 1 }]);
  });

  it("keeps an occurrence claimed when the hours are set after the scheduler's last read, while the dispatch still waits", async () => {
    let whileDispatchWaits: (() => Promise<void>) | undefined;
    const { repository, routine, run, scheduler, setHours, clock } = await setup({ beforeDispatch: async () => { await whileDispatchWaits?.(); } });
    whileDispatchWaits = () => setHours(weekdays);
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toMatchObject([{ scheduledFor: DUE, status: "claimed", attempts: 0, failureCode: null }]);

    whileDispatchWaits = undefined;
    clock.at = MONDAY_OPEN;
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
  });

  it("runs as soon as the owner removes the limit", async () => {
    const { run, scheduler, setHours } = await setup();
    await setHours(weekdays);
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    await setHours(null);
    await scheduler.tick();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
  });

  it("does not let held routines fill the due page: another owner's due routine still runs", async () => {
    const { h, pixel, repository, routine, run, scheduler, setHours } = await setup();
    const held = [routine];
    while (held.length < PAGE) held.push(await repository.create({ ownerId: OWNER, botId: pixel.id, chatId: CHAT, proposal, nextFireAt: DUE, now: CREATED }));
    const scout = await h.createAgent(OTHER, "Scout", 2);
    await insertChat(h.db, OTHER_CHAT, OTHER);
    await createBotBindingsRepository(h.db).bindDirect({ ownerId: OTHER, botId: scout.id, chatId: OTHER_CHAT, now: CREATED });
    // Due after every held routine, so it sorts behind them.
    const other = await repository.create({ ownerId: OTHER, botId: scout.id, chatId: OTHER_CHAT, proposal, nextFireAt: "2026-10-18T12:02:00.000Z", now: CREATED });
    await setHours(weekdays);
    await scheduler.tick();
    await scheduler.tick();
    expect(run.mock.calls.map(([called]) => called.routineId)).toEqual([other.routineId]);
    for (const entry of held) {
      expect(await repository.fires(OWNER, entry.routineId)).toEqual([]);
      expect((await repository.get(OWNER, entry.routineId))?.nextFireAt).toBe(DUE);
    }
  });
});

describe("what working hours do not hold", () => {
  it("a rabbit with no working hours runs its routine at any time", async () => {
    const { h, pixel, run, scheduler } = await setup();
    // A profile read creates the rabbit's row, with no hours.
    expect((await h.request(`/api/rabbits/${pixel.id}/profile`)).status).toBe(200);
    await scheduler.tick();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
  });

  it("a bot that is not a rabbit runs its routine at any time", async () => {
    const { h, pixel, run, scheduler } = await setup();
    // No profile was ever read or written for this bot: it has no rabbit row at all.
    const rows = await sql`SELECT 1 FROM rabbit_profiles WHERE owner_id = ${OWNER} AND rabbit_id = ${pixel.id}`.execute(h.db);
    expect(rows.rows).toEqual([]);
    await scheduler.tick();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
  });

  it("nothing while rabbits are off", async () => {
    const { run, scheduler, setHours } = await setup({ rabbitsOn: false });
    await setHours(weekdays);
    await scheduler.tick();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
  });

  it("work the owner starts: the pause every chat and tool call reads stays off outside the hours", async () => {
    const { h, pixel, now, enabled, setHours } = await setup();
    await setHours(weekdays);
    // The broker's gate is built from this reader; only the routine scheduler gets the hours as well.
    expect(await createRabbitPauseCheck({ enabled, paused: createRabbitPauseReader(h.db, now) })(OWNER, pixel.id)).toBe(false);
    expect(await createRabbitPauseCheck({ enabled, paused: createRabbitRoutineHoldReader(h.db, now) })(OWNER, pixel.id)).toBe(true);
  });

  it("an owner pause still holds a routine inside the working hours", async () => {
    const { h, pixel, repository, routine, run, scheduler, setHours, clock } = await setup();
    await setHours(weekdays);
    const current = await (await h.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    expect((await h.request(`/api/rabbits/${pixel.id}/pause`, { method: "POST",
      body: JSON.stringify({ baseRevision: current.profile.revision }), headers: { "content-type": "application/json" } })).status).toBe(200);
    clock.at = MONDAY_OPEN;
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toEqual([]);
  });

  it("a rabbit ledger from before working hours existed: routines run, and a pause still holds them", async () => {
    const { h, pixel, repository, routine, run, scheduler } = await setup({ migrate: (db) => runRabbitMigrations(db, RABBIT_MIGRATIONS.slice(0, 11)) });
    await sql`INSERT INTO rabbit_profiles (owner_id, rabbit_id, handle, career, look, paused_until, created_at, updated_at)
      VALUES (${OWNER}, ${pixel.id}, 'pixel', 'Assistant', '{"colour":"sky","ears":"up","eyes":"pill","accessory":"none"}'::jsonb, '9999-12-31T00:00:00.000Z', now(), now())`.execute(h.db);
    await scheduler.tick();
    expect(run).not.toHaveBeenCalled();
    expect(await repository.fires(OWNER, routine.routineId)).toEqual([]);
    await sql`UPDATE rabbit_profiles SET paused_until = NULL WHERE owner_id = ${OWNER}`.execute(h.db);
    await scheduler.tick();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
  });
});
