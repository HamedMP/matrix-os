/**
 * App OS `schedules.*` (spec 2796): the computer's gateway cron jobs and the owner's WS-4 bot routines as one
 * schedule list, served from the same services as `/api/cron` and `/api/bot-routines`. Gated by `studio_v2_agents`;
 * callers are checked against each operation's binding, as the rabbit operations do.
 */
import { appOsFailure, type AppOsCallName, type AppOsCallReply, type AppOsErrorCode, type AppOsInput } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, type PublicApiBinding } from "@matrix-os/contracts/public-api";
import {
  SCHEDULE_LIMITS, scheduleFromCronJob, scheduleFromRoutine, scheduleRunFromCronRun, scheduleRunFromRoutineFire,
  type CronJobView, type Schedule, type ScheduleComputer, type ScheduleRun,
} from "@matrix-os/contracts/schedules";
import type { BotRoutineCenterItem } from "@matrix-os/contracts";
import type { BotRoutineExecution } from "../bots/routine-execution.js";
import { BotStateError } from "../bots/repositories/shared.js";
import { CRON_RUN_LIMITS, type CronRunRecord } from "../cron/run-repository.js";
import { toCronRun, type CronRunsAccess } from "../cron/run-routes.js";
import { CreateCronJobBodySchema, agentCronScheduleAllowed } from "../cron/schemas.js";
import type { CronService } from "../cron/service.js";
import type { CronJob } from "../cron/types.js";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";

type ScheduleOperation = Extract<AppOsCallName, `schedules.${string}`>;
type Failure = Exclude<AppOsErrorCode, "approval_required">;
type RoutineAccess = Partial<Pick<BotRoutineExecution, "center" | "detail" | "controlOwner">>;

export interface ScheduleOperationServices {
  cronService: CronService;
  cronRuns: CronRunsAccess;
  /** Read per call: bot services start after cron. */
  routines(): RoutineAccess | undefined;
  /** This computer, which every cron job runs on. */
  computer: ScheduleComputer;
  /** The zone cron jobs saved without one run in (the server's). */
  fallbackTimeZone?: string;
  /** This computer's owners. Cron jobs and their runs belong to the computer, so only they may use these. */
  ownerIds: readonly string[];
}

/** A typed failure raised inside an operation; anything else answers `unavailable`. */
class ScheduleOperationError extends Error {
  constructor(readonly code: Failure) { super(code); }
}

const ROUTINE_PAGES = 3;
const RUN_DETAILS = 8;
const RUNS_PAGE = 50;
const isRoutineId = (id: string) => id.startsWith("rt_");
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function allowedCaller(name: ScheduleOperation, principal: RequestPrincipal, context: OperationContext): boolean {
  const binding: PublicApiBinding = PUBLIC_API_BINDINGS[name];
  if (context.caller.kind === "app") return binding.grantableTo.includes("app") && binding.grantableTo.includes("view");
  if (principal.source === "api-token") return binding.grantableTo.includes("token");
  return true;
}

function routineFailure(error: unknown): never {
  if (error instanceof BotStateError) {
    if (error.code === "not_found") throw new ScheduleOperationError("not_found");
    if (["conflict", "revision_conflict", "invalid_transition"].includes(error.code)) throw new ScheduleOperationError("conflict");
    throw new ScheduleOperationError("invalid_request");
  }
  throw error;
}

export function registerScheduleOperations(services: ScheduleOperationServices): () => void {
  const { cronService, cronRuns, computer } = services;
  const owners = new Set(services.ownerIds.map((id) => id.trim()).filter(Boolean));
  const fallbackZone = services.fallbackTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const computerFor = (id: string | null): ScheduleComputer =>
    id === null || id === computer.computerId ? computer : { computerId: id, label: "Another computer", kind: "owned", online: false, alwaysOn: true };

  function cronView(job: CronJob, lastRun?: CronRunRecord): CronJobView {
    return { ...job, ...(lastRun ? { lastRun: toCronRun(lastRun) } : {}) } as CronJobView;
  }
  function fromCron(job: CronJob, lastRun?: CronRunRecord): Schedule | null {
    const nextAt = job.paused === true ? null : cronService.nextRunFor(job.id)?.toISOString() ?? null;
    return scheduleFromCronJob(cronView(job, lastRun), { computer, fallbackZone, nextAt });
  }
  function findJob(id: string): CronJob {
    const job = cronService.listJobs().find((candidate) => candidate.id === id);
    if (!job) throw new ScheduleOperationError("not_found");
    return job;
  }
  async function latestRun(jobId: string): Promise<CronRunRecord | undefined> {
    if (!cronRuns.runs) return undefined;
    return (await cronRuns.runs.latestByJob(cronRuns.ownerId, [jobId])).get(jobId);
  }
  function requireSchedule(schedule: Schedule | null): Schedule {
    if (!schedule) throw new ScheduleOperationError("unavailable");
    return schedule;
  }

  async function routineItems(ownerId: string): Promise<BotRoutineCenterItem[]> {
    const center = services.routines()?.center;
    if (!center) return [];
    const items: BotRoutineCenterItem[] = [];
    let cursor: { before: string; beforeId: string } | undefined;
    for (let page = 0; page < ROUTINE_PAGES; page += 1) {
      const result = await center(ownerId, cursor ?? {});
      items.push(...result.items);
      if (!result.nextCursor) break;
      cursor = { before: result.nextCursor.before, beforeId: result.nextCursor.beforeId };
    }
    return items.filter((item) => item.status !== "archived");
  }
  /** Routines may fail alone: schedules still list from cron. */
  async function routinesOrNone(ownerId: string): Promise<BotRoutineCenterItem[]> {
    try {
      return await routineItems(ownerId);
    } catch (error: unknown) {
      console.warn("[schedules] routines unavailable", error instanceof Error ? error.name : "UnknownError");
      return [];
    }
  }
  async function routineSchedule(ownerId: string, routineId: string): Promise<Schedule> {
    const detail = services.routines()?.detail;
    if (!detail) throw new ScheduleOperationError("unavailable");
    const { routine } = await detail(ownerId, routineId).catch(routineFailure);
    return requireSchedule(scheduleFromRoutine(routine, computerFor(routine.computerId)));
  }
  async function routineRuns(ownerId: string, routineId: string): Promise<ScheduleRun[]> {
    const detail = services.routines()?.detail;
    if (!detail) return [];
    const { routine, history } = await detail(ownerId, routineId).catch(routineFailure);
    const name = clip(routine.proposal.name, 120);
    return history.map((fire) => ({ ...scheduleRunFromRoutineFire(fire, routine, computerFor(routine.computerId)), scheduleName: name }));
  }
  async function cronRunList(jobId: string | undefined, before: Date | undefined): Promise<ScheduleRun[]> {
    if (!cronRuns.runs) return [];
    const names = new Map(cronService.listJobs().map((job) => [job.id, clip(job.name, 120)]));
    const records = await cronRuns.runs.list({ ownerId: cronRuns.ownerId, ...(jobId ? { jobId } : {}), limit: CRON_RUN_LIMITS.listMax, ...(before ? { before } : {}) });
    return records.map((record) => ({ ...scheduleRunFromCronRun(toCronRun(record), computer), scheduleName: names.get(record.jobId) ?? "Deleted schedule" }));
  }

  async function setEnabled(principal: RequestPrincipal, input: AppOsInput<"schedules.pause">, enabled: boolean): Promise<Schedule> {
    if (isRoutineId(input.scheduleId)) {
      const controlOwner = services.routines()?.controlOwner;
      if (!controlOwner) throw new ScheduleOperationError("unavailable");
      await controlOwner(principal.userId, input.scheduleId, { status: enabled ? "active" : "paused", baseRevision: input.baseRevision }).catch(routineFailure);
      return routineSchedule(principal.userId, input.scheduleId);
    }
    // Cron jobs have no revision (always 1); the switch applies as asked.
    const result = cronService.setPaused(input.scheduleId, !enabled);
    if (result.status === "not_found") throw new ScheduleOperationError("not_found");
    if (result.status === "expired") throw new ScheduleOperationError("conflict");
    return requireSchedule(fromCron(result.job, await latestRun(result.job.id)));
  }

  const handlers: { [N in ScheduleOperation]: (principal: RequestPrincipal, input: AppOsInput<N>) => Promise<unknown> } = {
    async "schedules.list"(principal) {
      const jobs = cronService.listJobs();
      let latest = new Map<string, CronRunRecord>();
      if (cronRuns.runs) {
        try {
          latest = await cronRuns.runs.latestByJob(cronRuns.ownerId, jobs.map((job) => job.id));
        } catch (error: unknown) {
          console.warn("[schedules] cron runs unavailable", error instanceof Error ? error.name : "UnknownError");
        }
      }
      const items = [
        ...(await routinesOrNone(principal.userId)).map((item) => scheduleFromRoutine(item, computerFor(item.computerId))),
        ...jobs.map((job) => fromCron(job, latest.get(job.id))),
      ].filter((schedule): schedule is Schedule => schedule !== null);
      return { items: items.slice(0, SCHEDULE_LIMITS.listMax) };
    },

    async "schedules.runs"(principal, input) {
      const before = input.cursor ? new Date(input.cursor) : undefined;
      let runs: ScheduleRun[];
      if (input.scheduleId && isRoutineId(input.scheduleId)) runs = await routineRuns(principal.userId, input.scheduleId);
      else if (input.scheduleId) runs = await cronRunList(input.scheduleId, before);
      else {
        const recent = (await routinesOrNone(principal.userId)).filter((item) => item.lastFire)
          .sort((a, b) => b.lastFire!.scheduledFor.localeCompare(a.lastFire!.scheduledFor)).slice(0, RUN_DETAILS);
        const histories = await Promise.allSettled(recent.map((item) => routineRuns(principal.userId, item.routineId)));
        runs = histories.flatMap((history) => (history.status === "fulfilled" ? history.value : []));
        runs.push(...await cronRunList(undefined, before));
      }
      const page = runs.filter((run) => !before || Date.parse(run.startedAt) < before.getTime())
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      const items = page.slice(0, RUNS_PAGE);
      return { items, nextCursor: page.length > RUNS_PAGE ? items.at(-1)!.startedAt : null };
    },

    async "schedules.create"(_principal, input) {
      if (input.computerId !== computer.computerId) throw new ScheduleOperationError("invalid_request");
      const t = input.trigger;
      if (t.kind === "event") throw new ScheduleOperationError("invalid_request");
      const body = CreateCronJobBodySchema.safeParse({
        name: input.name, message: input.prompt, notify: input.notify,
        schedule: t.kind === "cron" ? { type: "cron", cron: t.expr, timezone: t.tz } : t.kind === "interval" ? { type: "interval", intervalMs: t.everyMs } : { type: "once", at: t.at },
        runAs: { kind: "agent", label: input.agent === "matrix" ? "Matrix" : input.agent, project: input.project },
      });
      if (!body.success || !agentCronScheduleAllowed(body.data.schedule)) throw new ScheduleOperationError("invalid_request");
      const job: CronJob = { id: crypto.randomUUID(), ...body.data, notify: body.data.notify ?? true, createdAt: new Date().toISOString() };
      cronService.addJob(job);
      return requireSchedule(fromCron(job));
    },

    "schedules.pause": (principal, input) => setEnabled(principal, input, false),
    "schedules.resume": (principal, input) => setEnabled(principal, input, true),

    async "schedules.delete"(_principal, input) {
      // Routines are archived through their own review flow.
      if (isRoutineId(input.scheduleId)) throw new ScheduleOperationError("invalid_request");
      if (!cronService.removeJob(input.scheduleId)) throw new ScheduleOperationError("not_found");
      if (cronRuns.runs) {
        try {
          await cronRuns.runs.deleteForJob(cronRuns.ownerId, input.scheduleId);
        } catch (error: unknown) {
          // The job is gone; its bounded history is pruned with later writes.
          console.warn("[schedules] cron run history delete failed", error instanceof Error ? error.name : "UnknownError");
        }
      }
      return { deleted: true };
    },

    async "schedules.run"(_principal, input) {
      if (isRoutineId(input.scheduleId)) throw new ScheduleOperationError("invalid_request");
      const job = findJob(input.scheduleId);
      const result = await cronRuns.runner.runNow(job);
      switch (result.status) {
        case "started":
          void result.done.catch((error: unknown) => console.warn("[schedules] run did not settle", error instanceof Error ? error.name : "UnknownError"));
          return { ...scheduleRunFromCronRun(toCronRun(result.run), computer), scheduleName: clip(job.name, 120) };
        case "busy": throw new ScheduleOperationError("conflict");
        case "capacity": throw new ScheduleOperationError("busy");
        case "not_runnable": throw new ScheduleOperationError("invalid_request");
        case "unavailable": throw new ScheduleOperationError("unavailable");
      }
    },
  };

  async function run<N extends ScheduleOperation>(name: N, principal: RequestPrincipal, input: AppOsInput<N>, context: OperationContext): Promise<AppOsCallReply> {
    try {
      if (!(await context.isEnabled("studio_v2_agents")) || context.signal?.aborted) return appOsFailure("unavailable");
      if (!owners.has(principal.userId) || !allowedCaller(name, principal, context)) return appOsFailure("denied");
      return { ok: true, result: await handlers[name](principal, input) };
    } catch (error: unknown) {
      if (error instanceof ScheduleOperationError) return appOsFailure(error.code);
      console.warn("[schedules] operation failed", { name, error: error instanceof Error ? error.name : "UnknownError" });
      return appOsFailure("unavailable");
    }
  }

  const releases: Array<() => void> = [];
  const close = () => { for (const release of releases.splice(0)) release(); };
  try {
    for (const name of Object.keys(handlers) as ScheduleOperation[]) {
      releases.push(registerOperationHandler(name, (principal, input, context) => run(name, principal, input as never, context)));
    }
  } catch (error: unknown) {
    close();
    throw error;
  }
  return close;
}
