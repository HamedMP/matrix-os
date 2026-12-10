import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Kysely } from "kysely";
import type { KernelEvent } from "@matrix-os/kernel";
import { BotRoutineCenterResponseSchema, BotRoutineDetailResponseSchema } from "@matrix-os/contracts";
import { createAppOsDispatch } from "../../../packages/gateway/src/app-os/dispatch.js";
import { BotStateError } from "../../../packages/gateway/src/bots/repositories/shared.js";
import { createCronJobRunner, type CronJobRunner } from "../../../packages/gateway/src/cron/agent-runner.js";
import {
  bootstrapCronRunDatabase, createCronRunRepository, type CronRunDatabase, type CronRunRepository,
} from "../../../packages/gateway/src/cron/run-repository.js";
import { createCronService, type CronService } from "../../../packages/gateway/src/cron/service.js";
import { createCronStore } from "../../../packages/gateway/src/cron/store.js";
import type { CronJob } from "../../../packages/gateway/src/cron/types.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { registerScheduleOperations } from "../../../packages/gateway/src/schedules/operations.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

// Outcome: a Studio app reads and manages schedules through App OS `schedules.*` instead of REST with a
// bearer. Faults detected: archived routines listed, a cron job's zone, pause state or next run lost,
// a stale routine revision overwriting a newer change, routines deleted or run through the cron path,
// a second run of one job, run history unbounded or out of order, and ops served while the flag is off
// or to an app that may not write.

const OWNER = "computer_owner";
const USER = { userId: "user_1", source: "jwt" as const };
const HEX = "0123456789abcdef01234567";
const COMPUTER = { computerId: "main", label: "Main computer", kind: "matrix" as const, online: true, alwaysOn: true };

const routine = (n: number, patch: Record<string, unknown> = {}) => ({
  routineId: `rt_${HEX.slice(0, 23)}${n}`, botId: "bot_abcdef12", chatId: `chat_routine${n}`,
  proposal: {
    name: `Routine ${n}`, prompt: "Check dependencies.", schedule: { kind: "cron", expr: "0 9 * * 1-5", tz: "Europe/Berlin" },
    selection: { instanceId: "matrix_chatgpt_plan", model: "gpt-5" }, authorizedEffects: ["read"],
  },
  computerId: null, status: "active", revision: 3, nextFireAt: "2026-12-10T08:00:00.000Z",
  requiresReview: false, targetAvailable: true, sourceAvailable: true,
  lastFire: {
    fireId: `fire_${HEX.slice(0, 23)}${n}`, taskId: `task_${HEX.slice(0, 23)}${n}`, scheduledFor: "2026-12-09T08:00:00.000Z",
    status: "completed", attempts: 1, failureCode: null, updatedAt: "2026-12-09T08:03:00.000Z",
  },
  ...patch,
});

let homePath: string;
let db: Kysely<CronRunDatabase>;
let runs: CronRunRepository;
let service: CronService;
let runner: CronJobRunner;
let release: (() => void) | null;
let flagOn: boolean;
let routineState: { status: "active" | "paused"; revision: number };
let releaseOps: () => void;

function cronJob(overrides: Partial<CronJob> = {}): CronJob {
  return {
    id: "job-1", name: "Nightly soak", message: "Run the soak suite.",
    schedule: { type: "cron", cron: "0 2 * * *", timezone: "Europe/Berlin" }, createdAt: "2026-12-01T00:00:00.000Z",
    runAs: { kind: "agent", label: "Matrix", project: null }, ...overrides,
  };
}

const routines = {
  center: vi.fn(async () => BotRoutineCenterResponseSchema.parse({
    items: [routine(1, { status: routineState.status, revision: routineState.revision }), routine(2, { status: "archived" })], pending: [], nextCursor: null,
  })),
  detail: vi.fn(async (_owner: string, id: string) => {
    if (id !== routine(1).routineId) throw new BotStateError("not_found");
    return BotRoutineDetailResponseSchema.parse({
      routine: routine(1, { status: routineState.status, revision: routineState.revision }),
      history: [routine(1).lastFire, { ...routine(1).lastFire, fireId: `fire_${HEX.slice(0, 22)}99`, scheduledFor: "2026-12-08T08:00:00.000Z", updatedAt: "2026-12-08T08:01:00.000Z" }],
    });
  }),
  controlOwner: vi.fn(async (_owner: string, _id: string, raw: unknown) => {
    const body = raw as { status: "active" | "paused"; baseRevision: number };
    if (body.baseRevision !== routineState.revision) throw new BotStateError("revision_conflict");
    routineState = { status: body.status, revision: routineState.revision + 1 };
    return { routineId: routine(1).routineId, status: body.status, revision: routineState.revision };
  }),
};

function dispatcher() {
  return createAppOsDispatch({
    terminal: null, terminalOwnerIds: [],
    operationHandler: createOperationHandlerLookup({ isEnabled: async (flag) => flag === "studio_v2_agents" && flagOn }),
  });
}

type Call = Parameters<ReturnType<typeof dispatcher>>[0];
async function call(operation: Call, input: unknown, options: { binding?: string; scope?: string; principal?: { userId: string; source: "jwt" } } = {}) {
  const scope = options.scope ?? (["schedules.list", "schedules.runs"].includes(operation) ? "schedules.read" : "schedules.write");
  return dispatcher()(operation, options.principal ?? USER, {
    ok: true, app: { identity: "studio", name: "Studio", declared: [], binding: options.binding ?? "owner" }, scope, input,
  } as never);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
  homePath = resolve(mkdtempSync(join(tmpdir(), "schedule-ops-")));
  mkdirSync(join(homePath, "system"), { recursive: true });
  const pglite = await createTestPGlite();
  db = new Kysely<CronRunDatabase>({ dialect: pglite.dialect });
  await bootstrapCronRunDatabase(db);
  runs = createCronRunRepository(db);
  release = null;
  flagOn = true;
  routineState = { status: "active", revision: 3 };
  runner = createCronJobRunner({
    ownerId: OWNER, runs,
    dispatcher: {
      dispatch: async (_message, _session, onEvent) => {
        await onEvent({ type: "init", sessionId: "sess-1" } as KernelEvent);
        await new Promise<void>((done) => { release = done; });
      },
    },
    channelManager: { send: vi.fn(async () => undefined) },
    logBestEffortFailure: vi.fn(),
  });
  const store = createCronStore(join(homePath, "system", "cron.json"));
  store.save([cronJob(), cronJob({ id: "paused-1", name: "Paused job", paused: true, schedule: { type: "interval", intervalMs: 3_600_000 } })]);
  service = createCronService({ store, onTrigger: vi.fn() });
  service.start();
  releaseOps = registerScheduleOperations({
    cronService: service, cronRuns: { ownerId: OWNER, runs, runner }, routines: () => routines, computer: COMPUTER, fallbackTimeZone: "UTC",
    ownerIds: [USER.userId],
  });
}, 30_000);

afterEach(async () => {
  release?.();
  releaseOps();
  clearOperationHandlers();
  runner.stop();
  service.stop();
  vi.useRealTimers();
  await db.destroy();
  rmSync(homePath, { recursive: true, force: true });
});

describe("schedules.* operations", () => {
  it("lists routines (not archived) and cron jobs with zone, pause state and next run", async () => {
    await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "Skipped", failureCode: "overlap", now: new Date("2026-12-10T02:00:00Z") });
    const reply = await call("schedules.list", {});
    expect(reply.ok).toBe(true);
    const { items } = (reply as { result: { items: Array<Record<string, unknown>> } }).result;
    expect(items.map((item) => item.name)).toEqual(["Routine 1", "Nightly soak", "Paused job"]);
    expect(items[1]).toMatchObject({
      trigger: { kind: "cron", expr: "0 2 * * *", tz: "Europe/Berlin" }, enabled: true, notify: true,
      nextAt: "2026-12-11T01:00:00.000Z", runsOn: { computerId: "main" }, lastRun: { status: "skipped", scheduleId: "job-1" },
    });
    expect(items[2]).toMatchObject({ enabled: false, nextAt: null, trigger: { kind: "interval", everyMs: 3_600_000 } });
  });

  it("still lists cron jobs when routines are unavailable", async () => {
    routines.center.mockRejectedValueOnce(new Error("pg down"));
    const reply = await call("schedules.list", {}) as { ok: true; result: { items: Array<{ name: string }> } };
    expect(reply.result.items.map((item) => item.name)).toEqual(["Nightly soak", "Paused job"]);
  });

  it("creates a cron job that runs through the Matrix agent", async () => {
    const reply = await call("schedules.create", {
      name: "Weekday audit", prompt: "Audit deps.", trigger: { kind: "cron", expr: "0 9 * * 1-5", tz: "Europe/Berlin" },
      project: "matrix-os", computerId: "main", agent: "matrix", notify: false,
    }) as { ok: true; result: { id: string; notify: boolean; target: unknown } };
    expect(reply.ok).toBe(true);
    expect(reply.result).toMatchObject({ notify: false, target: { kind: "agent", label: "Matrix", project: "matrix-os" } });
    const stored = service.listJobs().find((job) => job.id === reply.result.id);
    expect(stored).toMatchObject({ message: "Audit deps.", schedule: { type: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Berlin" }, notify: false });
    expect(stored).not.toHaveProperty("target");
  });

  it("refuses to create an event schedule, a bad cron expression, or one for another computer", async () => {
    const base = { name: "x", prompt: "y", project: null, computerId: "main", agent: "matrix", notify: true };
    expect(await call("schedules.create", { ...base, trigger: { kind: "event", source: "email", description: "When mail arrives" } })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(await call("schedules.create", { ...base, trigger: { kind: "cron", expr: "every morning", tz: "UTC" } })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(await call("schedules.create", { ...base, computerId: "laptop", trigger: { kind: "interval", everyMs: 60_000 } })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
  });

  it("pauses and resumes a routine on its revision and reports a stale one as a conflict", async () => {
    const id = routine(1).routineId;
    const paused = await call("schedules.pause", { scheduleId: id, baseRevision: 3 }) as { ok: true; result: Record<string, unknown> };
    expect(routines.controlOwner).toHaveBeenCalledWith(USER.userId, id, { status: "paused", baseRevision: 3 });
    expect(paused.result).toMatchObject({ id, enabled: false, revision: 4, nextAt: null });
    expect(await call("schedules.resume", { scheduleId: id, baseRevision: 3 })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await call("schedules.resume", { scheduleId: id, baseRevision: 4 })).toMatchObject({ ok: true, result: { enabled: true, revision: 5 } });
  });

  it("pauses and resumes a cron job", async () => {
    expect(await call("schedules.pause", { scheduleId: "job-1", baseRevision: 1 })).toMatchObject({ ok: true, result: { id: "job-1", enabled: false, nextAt: null } });
    expect(service.listJobs()[0]).toMatchObject({ paused: true });
    expect(await call("schedules.resume", { scheduleId: "job-1", baseRevision: 1 })).toMatchObject({ ok: true, result: { enabled: true } });
    expect(await call("schedules.pause", { scheduleId: "missing", baseRevision: 1 })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("deletes a cron job with its history and refuses to delete a routine", async () => {
    await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "Skipped", failureCode: "overlap" });
    expect(await call("schedules.delete", { scheduleId: "job-1" })).toEqual({ ok: true, result: { deleted: true } });
    expect(service.listJobs().map((job) => job.id)).toEqual(["paused-1"]);
    expect(await runs.list({ ownerId: OWNER, jobId: "job-1", limit: 10 })).toEqual([]);
    expect(await call("schedules.delete", { scheduleId: routine(1).routineId })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(await call("schedules.delete", { scheduleId: "job-1" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("runs a cron job now, refuses a second run, and refuses a routine", async () => {
    const started = await call("schedules.run", { scheduleId: "job-1" }) as { ok: true; result: Record<string, unknown> };
    expect(started.result).toMatchObject({ scheduleId: "job-1", scheduleName: "Nightly soak", status: "running", computer: { computerId: "main" } });
    expect(await call("schedules.run", { scheduleId: "job-1" })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await call("schedules.run", { scheduleId: routine(1).routineId })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(await call("schedules.run", { scheduleId: "missing" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("lists runs of routines and cron jobs newest first, per schedule, and pages by cursor", async () => {
    for (const hour of ["03", "05", "07"]) {
      await runs.skip({ ownerId: OWNER, jobId: "job-1", trigger: "schedule", summary: "Skipped", failureCode: "overlap", now: new Date(`2026-12-09T${hour}:00:00Z`) });
    }
    const all = await call("schedules.runs", {}) as { ok: true; result: { items: Array<{ scheduleName: string; startedAt: string }>; nextCursor: string | null } };
    expect(all.result.items.map((run) => [run.scheduleName, run.startedAt])).toEqual([
      ["Routine 1", "2026-12-09T08:00:00.000Z"], ["Nightly soak", "2026-12-09T07:00:00.000Z"], ["Nightly soak", "2026-12-09T05:00:00.000Z"],
      ["Nightly soak", "2026-12-09T03:00:00.000Z"], ["Routine 1", "2026-12-08T08:00:00.000Z"],
    ]);
    expect(all.result.nextCursor).toBeNull();

    const cron = await call("schedules.runs", { scheduleId: "job-1", cursor: "2026-12-09T07:00:00.000Z" }) as { ok: true; result: { items: Array<{ startedAt: string }> } };
    expect(cron.result.items.map((run) => run.startedAt)).toEqual(["2026-12-09T05:00:00.000Z", "2026-12-09T03:00:00.000Z"]);
    const one = await call("schedules.runs", { scheduleId: routine(1).routineId }) as { ok: true; result: { items: Array<{ chatId: string }> } };
    expect(one.result.items).toHaveLength(2);
    expect(one.result.items[0]).toMatchObject({ chatId: "chat_routine1" });
  });

  it("answers unavailable while the flag is off and denies writes to an app", async () => {
    flagOn = false;
    expect(await call("schedules.list", {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
    flagOn = true;
    expect(await call("schedules.delete", { scheduleId: "job-1" }, { binding: "app-binding" })).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(service.listJobs()).toHaveLength(2);
    expect(await call("schedules.list", {}, { binding: "app-binding" })).toMatchObject({ ok: true });
  });

  it("refuses anyone who is not this computer's owner: cron jobs and their runs belong to the computer", async () => {
    const member = { userId: "user_member", source: "jwt" as const };
    expect(await call("schedules.list", {}, { principal: member })).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await call("schedules.runs", {}, { principal: member })).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await call("schedules.run", { scheduleId: "job-1" }, { principal: member })).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await call("schedules.delete", { scheduleId: "job-1" }, { principal: member })).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(service.listJobs()).toHaveLength(2);
    expect(await runs.list({ ownerId: OWNER, limit: 10 })).toHaveLength(0);
  });
});
