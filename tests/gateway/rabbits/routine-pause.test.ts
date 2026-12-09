import { afterEach, describe, expect, it, vi } from "vitest";
import { createBotBindingsRepository } from "../../../packages/gateway/src/bots/repositories/bindings.js";
import { createBotRoutinesRepository } from "../../../packages/gateway/src/bots/repositories/routines.js";
import { nextBotRoutineFire } from "../../../packages/gateway/src/bots/routine-schedule.js";
import { createBotRoutineScheduler } from "../../../packages/gateway/src/bots/routine-scheduler.js";
import { createRabbitPauseCheck } from "../../../packages/gateway/src/rabbits/action-gate.js";
import { createRabbitPauseReader } from "../../../packages/gateway/src/rabbits/action-policy.js";
import type { BotRoutineProposal } from "../../../packages/contracts/src/bots/routines.js";
import { insertChat } from "../bots/bot-state-support.js";
import { createRabbitHarness, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const CREATED = "2026-10-18T12:00:00.000Z";
const DUE = "2026-10-18T12:01:00.000Z";
const LATER = "2026-10-18T12:02:30.000Z";
const CHAT = "chat_routine1";
const proposal: BotRoutineProposal = {
  name: "Daily check", prompt: "Summarize the saved test fixture", schedule: { kind: "interval", everyMs: 60_000 },
  selection: { instanceId: "matrix_chatgpt_plan", model: "gpt-test" }, authorizedEffects: ["read"],
};

/** A real rabbit with one due routine, the real routines repository, and the scheduler reading pause from the profile. */
async function setup(options: { rabbitsOn?: boolean; authorize?: () => Promise<boolean> } = {}) {
  const h = harness = await createRabbitHarness();
  const pixel = await h.createAgent(OWNER, "Pixel", 1);
  await insertChat(h.db, CHAT);
  await createBotBindingsRepository(h.db).bindDirect({ ownerId: OWNER, botId: pixel.id, chatId: CHAT, now: CREATED });
  const repository = createBotRoutinesRepository(h.db);
  const routine = await repository.create({ ownerId: OWNER, botId: pixel.id, chatId: CHAT, proposal, nextFireAt: DUE, now: CREATED });
  const run = vi.fn(async () => ({ status: "accepted" as const }));
  const scheduler = createBotRoutineScheduler({
    repository, authorize: options.authorize ?? (async () => true), run, now: () => new Date(LATER),
    paused: createRabbitPauseCheck({ enabled: async () => options.rabbitsOn ?? true, paused: createRabbitPauseReader(h.db, () => new Date(LATER)) }),
  });
  const post = async (action: "pause" | "resume") => {
    const current = await (await h.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    const response = await h.request(`/api/rabbits/${pixel.id}/${action}`, { method: "POST",
      body: JSON.stringify({ baseRevision: current.profile.revision }), headers: { "content-type": "application/json" } });
    expect(response.status).toBe(200);
  };
  return { repository, routine, run, scheduler, pause: () => post("pause"), resume: () => post("resume") };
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

  it("holds nothing while rabbits are off", async () => {
    const { run, scheduler, pause } = await setup({ rabbitsOn: false });
    await pause();
    await scheduler.tick();
    expect(run).toHaveBeenCalledOnce();
  });
});
