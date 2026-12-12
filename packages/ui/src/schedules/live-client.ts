import { z } from "zod/v4";
import {
  BotRoutineCenterResponseSchema, BotRoutineDetailResponseSchema,
  type BotRoutineCenterItem,
} from "@matrix-os/contracts";
import {
  CronJobViewSchema, CronRunListResponseSchema, CronRunStartResponseSchema,
  SCHEDULE_LIMITS, ScheduleConflictError, ScheduleListSchema, ScheduleRunListSchema, cronJobTrigger, scheduleFromCronJob, scheduleFromRoutine,
  scheduleRunFromCronRun, scheduleRunFromRoutineFire,
  type CreateSchedule, type CronJobView, type Schedule, type ScheduleClient, type ScheduleComputer, type ScheduleRun,
} from "@matrix-os/contracts/schedules";
import type { ScheduleGateway } from "./bound-schedule-gateway.js";
import { scheduleTemplates } from "./schedule-templates.js";
import { nextCronOccurrence } from "./schedule-time.js";

/**
 * Studio Schedules on real data (Figma 3e.1–3e.4):
 * - WS-4 bot routines (`/api/bot-routines`): own time zone, pause/resume on a revision, fire history as runs.
 * - Gateway cron jobs (`/api/cron`): the Matrix agent's schedules; New schedule creates one, Run now runs one, and
 *   each job's recorded runs (spec 2796) are its history.
 * Each run names its schedule explicitly, so per-schedule history never guesses.
 */
export interface LiveScheduleClientOptions {
  gateway: ScheduleGateway;
  /** The computer this host talks to; schedules without a computer run here. */
  computer: ScheduleComputer;
  /** Routines on hosted runtimes can carry the physical computer ID from their standing approval. */
  machineId?: string;
  /** Zone shown for cron jobs saved without one (they run in the server's zone). */
  fallbackTimeZone?: string;
  /** Clock for the Next column; tests pin it. */
  now?: () => Date;
}

const ROUTINE_PAGES = 3;
const RUN_DETAILS = 8;
const RUNS_SHOWN = 50;
const UNAVAILABLE = "Schedules are unavailable right now.";

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const gatewayStatus = (error: unknown) => error instanceof Error && "status" in error ? error.status : undefined;
const sortedRuns = (runs: ScheduleRun[]) => ScheduleRunListSchema.parse({ items: runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, RUNS_SHOWN) });

export function createLiveScheduleClient(options: LiveScheduleClientOptions): ScheduleClient {
  const { computer, gateway } = options;
  const zone = options.fallbackTimeZone ?? "UTC";
  const now = options.now ?? (() => new Date());
  /** Gateway cron reports no per-job next run; derive it from the expression (or interval / one-time instant). */
  function cronNext(job: CronJobView): string | null {
    if (job.paused === true) return null;
    const trigger = cronJobTrigger(job, zone);
    if (trigger.kind === "cron") return nextCronOccurrence(trigger.expr, trigger.tz, now());
    if (trigger.kind === "once") return new Date(trigger.at).getTime() > now().getTime() ? trigger.at : null;
    if (trigger.kind === "interval") {
      const anchor = new Date(job.lastRunAt ?? job.createdAt).getTime();
      return Number.isFinite(anchor) ? new Date(anchor + trigger.everyMs).toISOString() : null;
    }
    return null;
  }
  const computerFor = (id: string | null): ScheduleComputer =>
    id === null || id === computer.computerId || id === options.machineId
      ? computer : { computerId: id, label: "Another computer", kind: "owned", online: false, alwaysOn: true };

  function fromRoutine(item: BotRoutineCenterItem): Schedule | null {
    const schedule = scheduleFromRoutine(item, computerFor(item.computerId));
    if (!schedule) console.warn("[schedules] routine skipped: unsupported shape");
    return schedule && { ...schedule, pausable: schedule.runsOn.computerId === computer.computerId
      && (item.status === "active" || item.status === "paused")
      && Boolean(gateway.controlRoutine && (gateway.canControlRoutines?.() ?? true)) };
  }
  function fromCron(job: CronJobView): Schedule | null {
    const schedule = scheduleFromCronJob(job, { computer, fallbackZone: zone, nextAt: cronNext(job) });
    if (!schedule) console.warn("[schedules] cron job skipped: unsupported shape");
    return schedule && { ...schedule, pausable: Boolean(gateway.pauseCron) };
  }

  async function routines(signal?: AbortSignal): Promise<BotRoutineCenterItem[]> {
    const items: BotRoutineCenterItem[] = [];
    let cursor: { before: string; beforeId: string } | undefined;
    for (let page = 0; page < ROUTINE_PAGES; page += 1) {
      const result = BotRoutineCenterResponseSchema.parse(await gateway.listRoutines(cursor, signal));
      items.push(...result.items);
      if (!result.nextCursor) break;
      cursor = { before: result.nextCursor.before, beforeId: result.nextCursor.beforeId };
    }
    return items.filter((item) => item.status !== "archived");
  }
  async function cronJobs(signal?: AbortSignal): Promise<CronJobView[]> {
    return z.array(CronJobViewSchema).max(500).parse(await gateway.listCron(signal));
  }
  async function routineDetail(id: string, signal?: AbortSignal) {
    return BotRoutineDetailResponseSchema.parse(await gateway.routineDetail(id, signal));
  }
  /** Both sources, each allowed to fail alone; only both failing is an error. */
  async function both(signal?: AbortSignal) {
    const [r, c] = await Promise.allSettled([routines(signal), cronJobs(signal)]);
    signal?.throwIfAborted();
    for (const result of [r, c]) {
      if (result.status === "rejected") console.warn("[schedules] source unavailable", result.reason instanceof Error ? result.reason.name : "UnknownError");
    }
    if (r.status === "rejected" && c.status === "rejected") throw new Error(UNAVAILABLE);
    return { routineItems: r.status === "fulfilled" ? r.value : [], cron: c.status === "fulfilled" ? c.value : [] };
  }
  /** A cron job's recorded runs; its listed last run alone on a gateway without run history. */
  async function cronRuns(schedule: Schedule, signal?: AbortSignal): Promise<ScheduleRun[]> {
    const name = schedule.name;
    try {
      const { runs } = CronRunListResponseSchema.parse(await gateway.cronRuns(schedule.id, signal));
      if (runs.some((run) => run.scheduleId !== schedule.id)) throw new Error(UNAVAILABLE);
      return runs.map((run) => ({ ...scheduleRunFromCronRun(run, computer), scheduleName: name }));
    } catch (failure: unknown) {
      if (gatewayStatus(failure) !== 404) throw failure;
      return schedule.lastRun ? [{ ...schedule.lastRun, scheduleName: name }] : [];
    }
  }
  async function runsForRoutine(id: string, signal?: AbortSignal): Promise<ScheduleRun[]> {
    const { routine, history } = await routineDetail(id, signal);
    if (routine.routineId !== id) throw new Error(UNAVAILABLE);
    return history.map((fire) => ({ ...scheduleRunFromRoutineFire(fire, routine, computerFor(routine.computerId)), scheduleName: clip(routine.proposal.name, 120) }));
  }

  return {
    async list(signal) {
      const { routineItems, cron } = await both(signal);
      const items = [...routineItems.map(fromRoutine), ...cron.map(fromCron)].filter((s): s is Schedule => s !== null);
      return ScheduleListSchema.parse({ items: items.slice(0, SCHEDULE_LIMITS.listMax) });
    },
    async runs(signal) {
      const { routineItems, cron } = await both(signal);
      const recent = routineItems.filter((item) => item.lastFire).sort((a, b) => b.lastFire!.scheduledFor.localeCompare(a.lastFire!.scheduledFor)).slice(0, RUN_DETAILS);
      const ran = cron.filter((job) => job.lastRun || job.lastRunAt)
        .sort((a, b) => (b.lastRun?.startedAt ?? b.lastRunAt ?? "").localeCompare(a.lastRun?.startedAt ?? a.lastRunAt ?? "")).slice(0, RUN_DETAILS)
        .map(fromCron).filter((schedule): schedule is Schedule => schedule !== null);
      const details = await Promise.allSettled([...recent.map((item) => runsForRoutine(item.routineId, signal)), ...ran.map((schedule) => cronRuns(schedule, signal))]);
      const runs: ScheduleRun[] = [];
      for (const detail of details) {
        if (detail.status === "rejected") { console.warn("[schedules] run history unavailable", detail.reason instanceof Error ? detail.reason.name : "UnknownError"); continue; }
        runs.push(...detail.value);
      }
      return sortedRuns(runs);
    },
    async runsForSchedule(schedule, signal) {
      return sortedRuns(await (schedule.id.startsWith("rt_") ? runsForRoutine(schedule.id, signal) : cronRuns(schedule, signal)));
    },
    async templates() {
      return scheduleTemplates(Intl.DateTimeFormat().resolvedOptions().timeZone);
    },
    async options() {
      return { projects: [], computers: [computer], agents: [{ id: "matrix", label: "Matrix", detail: "" }] };
    },
    async setEnabled(id, body) {
      if (!id.startsWith("rt_")) {
        if (!gateway.pauseCron) throw new Error(UNAVAILABLE);
        try {
          const job = fromCron(CronJobViewSchema.parse(await gateway.pauseCron(id, !body.enabled)));
          if (!job) throw new Error(UNAVAILABLE);
          return job;
        } catch (failure: unknown) {
          if (gatewayStatus(failure) === 409) throw new Error("This one-time schedule has already passed.");
          throw failure;
        }
      }
      if (!gateway.controlRoutine || gateway.canControlRoutines?.() === false) throw new Error(UNAVAILABLE);
      try {
        await gateway.controlRoutine(id, { status: body.enabled ? "active" : "paused", baseRevision: body.baseRevision });
      } catch (failure: unknown) {
        if (gatewayStatus(failure) === 409) {
          const current = fromRoutine((await routineDetail(id)).routine);
          if (current) throw new ScheduleConflictError(current);
        }
        throw failure;
      }
      const saved = fromRoutine((await routineDetail(id)).routine);
      if (!saved) throw new Error(UNAVAILABLE);
      return saved;
    },
    async create(input: CreateSchedule) {
      if (!gateway.createCron) throw new Error(UNAVAILABLE);
      const t = input.trigger;
      const schedule = t.kind === "cron" ? { type: "cron", cron: t.expr, timezone: t.tz }
        : t.kind === "interval" ? { type: "interval", intervalMs: t.everyMs }
          : t.kind === "once" ? { type: "once", at: t.at } : null;
      if (!schedule) throw new Error("This kind of schedule isn't available yet.");
      // Defaults stay off the wire so gateways before spec 2796 (strict bodies) still accept the common case.
      const custom = input.project !== null || input.agent !== "matrix";
      const job = CronJobViewSchema.parse(await gateway.createCron({
        name: input.name, message: input.prompt, schedule,
        ...(input.notify ? {} : { notify: false }),
        ...(custom ? { runAs: { kind: "agent" as const, label: input.agent === "matrix" ? "Matrix" : clip(input.agent, 80), project: input.project } } : {}),
      }));
      const created = fromCron(job);
      if (!created) throw new Error(UNAVAILABLE);
      return created;
    },
    ...(gateway.runCron ? { async runNow(id: string) {
      if (id.startsWith("rt_")) throw new Error("Run now isn't available for this schedule yet.");
      let started;
      try {
        started = CronRunStartResponseSchema.parse(await gateway.runCron!(id)).run;
      } catch (failure: unknown) {
        const status = gatewayStatus(failure);
        if (status === 409) throw new Error("This schedule is already running.");
        if (status === 404) throw new Error("This schedule no longer exists.");
        if (status === 429) throw new Error("Too many schedules are running. Try again shortly.");
        throw new Error(UNAVAILABLE);
      }
      // The run has started; a list failure only costs the run its schedule's name.
      let name = "Schedule";
      try {
        name = (await cronJobs()).find((candidate) => candidate.id === id)?.name ?? name;
      } catch (failure: unknown) {
        console.warn("[schedules] schedule name unavailable", failure instanceof Error ? failure.name : "UnknownError");
      }
      return { ...scheduleRunFromCronRun(started, computer), scheduleName: clip(name, 120) };
    } } : {}),
  };
}
