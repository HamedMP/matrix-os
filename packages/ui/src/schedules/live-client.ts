import { z } from "zod/v4";
import {
  BotRoutineCenterResponseSchema, BotRoutineDetailResponseSchema,
  type BotRoutineCenterItem,
} from "@matrix-os/contracts";
import {
  ScheduleConflictError, ScheduleListSchema, ScheduleRunListSchema, ScheduleSchema, SCHEDULE_LIMITS,
  type CreateSchedule, type Schedule, type ScheduleClient, type ScheduleComputer, type ScheduleRun, type ScheduleTrigger,
} from "@matrix-os/contracts/schedules";
import { StudioGatewayError, type StudioScheduleGateway } from "@matrix-os/client";
import { scheduleTemplates } from "./schedule-templates.js";
import { nextCronOccurrence } from "./schedule-time.js";

/**
 * Studio Schedules on real data (Figma 3e.1–3e.4), through `@matrix-os/client`'s schedule gateway:
 * - WS-4 bot routines (`/api/bot-routines`): own time zone, pause/resume on a revision, fire history as runs.
 * - Gateway cron jobs (`/api/cron`): the Matrix agent's schedules; New schedule creates one.
 * Each run names its schedule explicitly (a routine's fire history), so per-schedule history never guesses.
 */
export interface LiveScheduleClientOptions {
  /** `createStudioScheduleGateway(hostRequest)` from `@matrix-os/client`. */
  gateway: StudioScheduleGateway;
  /** The computer this host talks to; schedules without a computer run here. */
  computer: ScheduleComputer;
  /** Zone shown for cron jobs saved without one (they run in the server's zone). */
  fallbackTimeZone?: string;
  /** Clock for the Next column; tests pin it. */
  now?: () => Date;
}

const ROUTINE_PAGES = 3;
const RUN_DETAILS = 8;
const RUNS_SHOWN = 50;
const UNAVAILABLE = "Schedules are unavailable right now.";

const CronJobSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  name: z.string().min(1).max(500),
  message: z.string().min(1).max(20_000),
  schedule: z.discriminatedUnion("type", [
    z.object({ type: z.literal("cron"), cron: z.string().max(128), timezone: z.string().max(64).optional() }),
    z.object({ type: z.literal("interval"), intervalMs: z.number().int().positive() }),
    z.object({ type: z.literal("once"), at: z.string().max(64) }),
  ]),
  createdAt: z.string().max(64),
  lastRunAt: z.string().max(64).optional(),
  paused: z.boolean().optional(),
});
type CronJob = z.infer<typeof CronJobSchema>;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

type FireView = NonNullable<BotRoutineCenterItem["lastFire"]>;
function fireRun(fire: FireView, item: BotRoutineCenterItem, computer: ScheduleComputer): Omit<ScheduleRun, "scheduleName"> {
  const settled = fire.status !== "claimed" && fire.status !== "dispatched";
  const status: ScheduleRun["status"] = fire.status === "completed" ? "succeeded" : fire.status === "cancelled" ? "skipped" : settled ? "failed" : "running";
  const summary = fire.status === "completed" ? "Done" : fire.status === "cancelled" ? "Skipped" : fire.status === "uncertain" ? "Outcome unknown"
    : fire.status === "failed" ? (fire.failureCode ? `Failed: ${fire.failureCode.replaceAll("_", " ")}` : "Failed") : "Running";
  const duration = settled ? new Date(fire.updatedAt).getTime() - new Date(fire.scheduledFor).getTime() : NaN;
  return {
    runId: fire.fireId, scheduleId: item.routineId, startedAt: fire.scheduledFor, durationMs: Number.isFinite(duration) && duration >= 0 ? duration : null,
    // A failed run reads "Open logs" (Figma 3e.4); its chat holds the run's output and failure.
    status, computer, summary, exitCode: null, open: status === "failed" ? "logs" : "chat", chatId: item.chatId,
  };
}

export function createLiveScheduleClient(options: LiveScheduleClientOptions): ScheduleClient {
  const { computer, gateway } = options;
  const zone = options.fallbackTimeZone ?? "UTC";
  const now = options.now ?? (() => new Date());
  /** Gateway cron reports no per-job next run; derive it from the expression (or interval / one-time instant). */
  function cronNext(job: CronJob, trigger: ScheduleTrigger): string | null {
    if (job.paused === true) return null;
    if (trigger.kind === "cron") return nextCronOccurrence(trigger.expr, trigger.tz, now());
    if (trigger.kind === "once") return new Date(trigger.at).getTime() > now().getTime() ? trigger.at : null;
    if (trigger.kind === "interval") {
      const anchor = new Date(job.lastRunAt ?? job.createdAt).getTime();
      return Number.isFinite(anchor) ? new Date(anchor + trigger.everyMs).toISOString() : null;
    }
    return null;
  }
  const computerFor = (id: string | null): ScheduleComputer =>
    id === null || id === computer.computerId ? computer : { computerId: id, label: "Another computer", kind: "owned", online: false, alwaysOn: true };

  function fromRoutine(item: BotRoutineCenterItem): Schedule | null {
    const runsOn = computerFor(item.computerId);
    const parsed = ScheduleSchema.safeParse({
      id: item.routineId, name: clip(item.proposal.name, 120), prompt: item.proposal.prompt, trigger: item.proposal.schedule,
      condition: item.requiresReview ? "waiting for your review" : null,
      target: { kind: "agent", label: clip(item.proposal.selection.model, 80), project: null }, runsOn,
      enabled: item.status === "active", pausable: true, notify: true, revision: item.revision,
      lastRun: item.lastFire ? fireRun(item.lastFire, item, runsOn) : null, nextAt: item.status === "active" ? item.nextFireAt : null,
      runCount: 0, savedMinutesPerWeek: 0,
    });
    if (!parsed.success) console.warn("[schedules] routine skipped: unsupported shape");
    return parsed.success ? parsed.data : null;
  }

  function cronTrigger(job: CronJob): ScheduleTrigger {
    if (job.schedule.type === "cron") return { kind: "cron", expr: job.schedule.cron, tz: job.schedule.timezone ?? zone };
    if (job.schedule.type === "interval") return { kind: "interval", everyMs: job.schedule.intervalMs };
    return { kind: "once", at: job.schedule.at };
  }
  function fromCron(job: CronJob): Schedule | null {
    const trigger = cronTrigger(job);
    const parsed = ScheduleSchema.safeParse({
      id: job.id, name: clip(job.name, 120), prompt: clip(job.message, SCHEDULE_LIMITS.promptMax), trigger, condition: null,
      target: { kind: "agent", label: "Matrix", project: null }, runsOn: computer, enabled: job.paused !== true, pausable: true, notify: true, revision: 1,
      lastRun: job.lastRunAt ? { runId: `cron-${job.id.slice(0, 50)}`, scheduleId: job.id, startedAt: job.lastRunAt, durationMs: null, status: "succeeded", computer, summary: "Sent to Matrix", exitCode: null, open: "chat", chatId: null } : null,
      nextAt: cronNext(job, trigger), runCount: 0, savedMinutesPerWeek: 0,
    });
    if (!parsed.success) console.warn("[schedules] cron job skipped: unsupported shape");
    return parsed.success ? parsed.data : null;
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
  async function cronJobs(signal?: AbortSignal): Promise<CronJob[]> {
    return z.array(CronJobSchema).max(500).parse(await gateway.listCron(signal));
  }
  async function routineDetail(id: string, signal?: AbortSignal) {
    return BotRoutineDetailResponseSchema.parse(await gateway.routineDetail(id, signal));
  }
  /** Both sources, each allowed to fail alone; only both failing is an error. */
  async function both(signal?: AbortSignal) {
    const [r, c] = await Promise.allSettled([routines(signal), cronJobs(signal)]);
    for (const result of [r, c]) {
      if (result.status === "rejected") console.warn("[schedules] source unavailable", result.reason instanceof Error ? result.reason.name : "UnknownError");
    }
    if (r.status === "rejected" && c.status === "rejected") throw new Error(UNAVAILABLE);
    return { routineItems: r.status === "fulfilled" ? r.value : [], cron: c.status === "fulfilled" ? c.value : [] };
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
      const details = await Promise.allSettled(recent.map((item) => routineDetail(item.routineId, signal)));
      const runs: ScheduleRun[] = [];
      for (const detail of details) {
        if (detail.status === "rejected") { console.warn("[schedules] run history unavailable", detail.reason instanceof Error ? detail.reason.name : "UnknownError"); continue; }
        const { routine, history } = detail.value;
        for (const fire of history) runs.push({ ...fireRun(fire, routine, computerFor(routine.computerId)), scheduleName: clip(routine.proposal.name, 120) });
      }
      for (const job of cron) {
        const schedule = fromCron(job);
        if (schedule?.lastRun) runs.push({ ...schedule.lastRun, scheduleName: schedule.name });
      }
      runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      return ScheduleRunListSchema.parse({ items: runs.slice(0, RUNS_SHOWN) });
    },
    async templates() {
      return scheduleTemplates(Intl.DateTimeFormat().resolvedOptions().timeZone);
    },
    async options() {
      return { projects: [], computers: [computer], agents: [{ id: "matrix", label: "Matrix", detail: "" }] };
    },
    async setEnabled(id, body) {
      if (!id.startsWith("rt_")) {
        try {
          const job = fromCron(CronJobSchema.parse(await gateway.pauseCron(id, !body.enabled)));
          if (!job) throw new Error(UNAVAILABLE);
          return job;
        } catch (failure: unknown) {
          if (failure instanceof StudioGatewayError && failure.status === 409) throw new Error("This one-time schedule has already passed.");
          throw failure;
        }
      }
      try {
        await gateway.controlRoutine(id, { status: body.enabled ? "active" : "paused", baseRevision: body.baseRevision });
      } catch (failure: unknown) {
        if (failure instanceof StudioGatewayError && failure.status === 409) {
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
      const t = input.trigger;
      const schedule = t.kind === "cron" ? { type: "cron", cron: t.expr, timezone: t.tz }
        : t.kind === "interval" ? { type: "interval", intervalMs: t.everyMs }
          : t.kind === "once" ? { type: "once", at: t.at } : null;
      if (!schedule) throw new Error("This kind of schedule isn't available yet.");
      const job = CronJobSchema.parse(await gateway.createCron({ name: input.name, message: input.prompt, schedule }));
      const created = fromCron(job);
      if (!created) throw new Error(UNAVAILABLE);
      return created;
    },
  };
}
