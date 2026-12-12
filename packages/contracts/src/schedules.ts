import { z } from "zod/v4";
import { BotRoutineScheduleSchema } from "#bots/routines";
import type { BotRoutineCenterItem } from "./bots/routine-management.js";

/**
 * One schedule model for Studio Schedules (Figma 3e.1–3e.4) and Simple mode Automations (31.2).
 * Timing reuses the routine schedule (once / interval / cron with a time zone) so Rabbit routines
 * (WS-6) project into it unchanged; event triggers cover "when an invoice arrives by email".
 * Runs come from the WS-4 run API (`rabbits.activity.*`, `agents.nodes.list`); Rabbit history has no
 * schedule id, so each run here carries the schedule it belongs to explicitly.
 */
const Text = (max: number) => z.string().trim().min(1).max(max);
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Instant = z.iso.datetime({ offset: true });

export const SCHEDULE_LIMITS = { listMax: 100, runsMax: 100, templatesMax: 12, promptMax: 4096 } as const;
export const SCHEDULE_CONTROL_HEADER = "x-matrix-schedule-control";
export const SCHEDULE_ROUTINE_CONTROL_VERSION = "routine-v1";
export const BOT_ROUTINES_PATH = "/api/bot-routines";
export const BOUND_ROUTINE_CONTROL_ACTION = "control-for-computer";
export const CRON_JOBS_PATH = "/api/cron";
export const BOUND_CRON_JOBS_PATH = `${CRON_JOBS_PATH}/for-computer`;
export const BOUND_CRON_RUNS_ACTION = "runs-for-computer";

export const botRoutinePath = (id: string) => `${BOT_ROUTINES_PATH}/${encodeURIComponent(id)}`;
export const boundRoutineControlPath = (id: string) => `${botRoutinePath(id)}/${BOUND_ROUTINE_CONTROL_ACTION}`;
export const boundCronJobRunsPath = (id: string) => `${CRON_JOBS_PATH}/${encodeURIComponent(id)}/${BOUND_CRON_RUNS_ACTION}`;

export const ScheduleEventTriggerSchema = z.strictObject({
  kind: z.literal("event"),
  source: z.enum(["email", "inbox", "webhook", "file"]),
  /** Plain words, e.g. "When an invoice arrives by email". */
  description: Text(160),
});
export const ScheduleTriggerSchema = z.discriminatedUnion("kind", [...BotRoutineScheduleSchema.options, ScheduleEventTriggerSchema]);
export type ScheduleTrigger = z.infer<typeof ScheduleTriggerSchema>;

export const ScheduleTargetSchema = z.strictObject({
  kind: z.enum(["agent", "rabbit", "shell"]),
  /** "claude", "codex", "shell", "Sonnet 5", or a Rabbit's name. */
  label: Text(80),
  project: z.string().trim().max(80).nullable(),
});

export const ScheduleComputerSchema = z.strictObject({
  computerId: Text(128),
  label: Text(80),
  /** Picks the computer icon: this device, an SSH host, the Matrix cloud computer, or an owned machine. */
  kind: z.enum(["local", "ssh", "matrix", "owned"]),
  online: z.boolean(),
  /** False for a laptop: schedules run only while it is awake (3e.2 note). */
  alwaysOn: z.boolean(),
});
export type ScheduleComputer = z.infer<typeof ScheduleComputerSchema>;

export const ScheduleRunStatusSchema = z.enum(["running", "succeeded", "failed", "waiting", "skipped"]);
export type ScheduleRunStatus = z.infer<typeof ScheduleRunStatusSchema>;
export const ScheduleRunSchema = z.strictObject({
  runId: Id,
  scheduleId: Id,
  scheduleName: Text(120),
  startedAt: Instant,
  durationMs: z.number().int().nonnegative().nullable(),
  status: ScheduleRunStatusSchema,
  computer: ScheduleComputerSchema,
  /** One line: "2 patch PRs opened · 1 risky PR flagged", "Soak failed: …". */
  summary: z.string().trim().max(200),
  exitCode: z.number().int().nullable(),
  /** What "Open" opens: a chat, a terminal tab, or the logs. */
  open: z.enum(["chat", "terminal", "logs"]),
  /** The chat a run reported to, when the scheduler knows it (bot routines). */
  chatId: z.string().regex(/^chat_[A-Za-z0-9_-]{1,128}$/).nullable().optional(),
});
export type ScheduleRun = z.infer<typeof ScheduleRunSchema>;

/**
 * One gateway cron run as `GET /api/cron/:id/runs` and `POST /api/cron/:id/run` send it (spec 2796): a schedule run
 * without the parts only the reader knows (the schedule's name and the computer it asked).
 */
export const CronRunSchema = ScheduleRunSchema.omit({ scheduleName: true, computer: true });
export type CronRun = z.infer<typeof CronRunSchema>;
export const CronRunListResponseSchema = z.strictObject({ runs: z.array(CronRunSchema).max(SCHEDULE_LIMITS.runsMax) });
export const CronRunStartResponseSchema = z.strictObject({ run: CronRunSchema });

export const ScheduleSchema = z.strictObject({
  id: Id,
  name: Text(120),
  prompt: Text(SCHEDULE_LIMITS.promptMax),
  trigger: ScheduleTriggerSchema,
  /** Extra plain-words condition shown after the trigger, e.g. "asks you over $50". */
  condition: z.string().trim().max(120).nullable(),
  target: ScheduleTargetSchema,
  runsOn: ScheduleComputerSchema,
  enabled: z.boolean(),
  /** False when its scheduler can't pause it yet (gateway cron); the switch is then read-only. */
  pausable: z.boolean().optional(),
  notify: z.boolean(),
  revision: z.number().int().positive(),
  lastRun: ScheduleRunSchema.omit({ scheduleName: true }).nullable(),
  nextAt: Instant.nullable(),
  runCount: z.number().int().nonnegative(),
  savedMinutesPerWeek: z.number().int().nonnegative(),
});
export type Schedule = z.infer<typeof ScheduleSchema>;

export const ScheduleListSchema = z.strictObject({ items: z.array(ScheduleSchema).max(SCHEDULE_LIMITS.listMax) });
export const ScheduleRunListSchema = z.strictObject({ items: z.array(ScheduleRunSchema).max(SCHEDULE_LIMITS.runsMax) });
export const ScheduleTemplateSchema = z.strictObject({ id: Id, category: Text(40), name: Text(120), summary: Text(160), prompt: Text(SCHEDULE_LIMITS.promptMax), trigger: ScheduleTriggerSchema });
export const ScheduleTemplateListSchema = z.strictObject({ items: z.array(ScheduleTemplateSchema).max(SCHEDULE_LIMITS.templatesMax) });

export const SetScheduleEnabledSchema = z.strictObject({ enabled: z.boolean(), baseRevision: z.number().int().positive() });
export const CreateScheduleSchema = z.strictObject({
  name: Text(120),
  prompt: Text(SCHEDULE_LIMITS.promptMax),
  trigger: ScheduleTriggerSchema,
  project: z.string().trim().max(80).nullable(),
  computerId: Text(128),
  agent: Text(80),
  notify: z.boolean(),
});
export type CreateSchedule = z.infer<typeof CreateScheduleSchema>;

/** Choices for the New schedule dialog (3e.3). */
export const ScheduleOptionsSchema = z.strictObject({
  projects: z.array(Text(80)).max(100),
  computers: z.array(ScheduleComputerSchema).max(32),
  agents: z.array(z.strictObject({ id: Id, label: Text(80), detail: z.string().trim().max(40) })).max(32),
});
export type ScheduleOptions = z.infer<typeof ScheduleOptionsSchema>;

export class ScheduleConflictError extends Error {
  readonly code = "revision_conflict";
  readonly current: Schedule;
  constructor(current: Schedule) { super("revision_conflict"); this.current = current; }
}

/** Studio Schedules and Simple mode Automations read only this (phase 1 fixtures; then the SDK). */
export interface ScheduleClient {
  list(signal?: AbortSignal): Promise<z.infer<typeof ScheduleListSchema>>;
  runs(signal?: AbortSignal): Promise<z.infer<typeof ScheduleRunListSchema>>;
  runsForSchedule?(schedule: Schedule, signal?: AbortSignal): Promise<z.infer<typeof ScheduleRunListSchema>>;
  templates(signal?: AbortSignal): Promise<z.infer<typeof ScheduleTemplateListSchema>>;
  /** Rejects with ScheduleConflictError when someone else changed it first. */
  setEnabled(id: string, body: z.infer<typeof SetScheduleEnabledSchema>): Promise<Schedule>;
  options(signal?: AbortSignal): Promise<ScheduleOptions>;
  create(body: CreateSchedule): Promise<Schedule>;
  /** Run an existing schedule now (row menu). Absent when no scheduler supports it; the action is hidden. */
  runNow?(id: string): Promise<ScheduleRun>;
  /** "Run once now" in the New schedule dialog: runs the draft without saving it. Absent: hidden. */
  runOnce?(body: CreateSchedule): Promise<ScheduleRun>;
}

/*
 * Projections into the schedule model, shared by Studio's REST adapter (packages/ui live-client) and the gateway's
 * `schedules.*` App OS operations, so both show a routine or a cron job the same way.
 */

/** A gateway cron job as `/api/cron` sends it. Lenient (extra fields, older gateways) because Studio reads any version. */
export const CronJobViewSchema = z.object({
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
  /** A reminder sent to a channel; a job without one runs through the Matrix agent (spec 2796). */
  target: z.object({ channel: z.string().max(32).optional(), chatId: z.string().max(256).optional() }).optional(),
  notify: z.boolean().optional(),
  runAs: z.object({ kind: ScheduleTargetSchema.shape.kind, label: z.string().max(80), project: z.string().max(80).nullable() }).optional(),
  /** The job's latest recorded run; gateways before spec 2796 never send it. */
  lastRun: CronRunSchema.optional(),
});
export type CronJobView = z.infer<typeof CronJobViewSchema>;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

type RoutineFire = NonNullable<BotRoutineCenterItem["lastFire"]>;
/** One routine fire as a run of its routine. */
export function scheduleRunFromRoutineFire(fire: RoutineFire, item: BotRoutineCenterItem, computer: ScheduleComputer): Omit<ScheduleRun, "scheduleName"> {
  const settled = fire.status !== "claimed" && fire.status !== "dispatched";
  const status: ScheduleRunStatus = fire.status === "completed" ? "succeeded" : fire.status === "cancelled" ? "skipped" : settled ? "failed" : "running";
  const summary = fire.status === "completed" ? "Done" : fire.status === "cancelled" ? "Skipped" : fire.status === "uncertain" ? "Outcome unknown"
    : fire.status === "failed" ? (fire.failureCode ? `Failed: ${fire.failureCode.replaceAll("_", " ")}` : "Failed") : "Running";
  const duration = settled ? new Date(fire.updatedAt).getTime() - new Date(fire.scheduledFor).getTime() : NaN;
  return {
    runId: fire.fireId, scheduleId: item.routineId, startedAt: fire.scheduledFor, durationMs: Number.isFinite(duration) && duration >= 0 ? duration : null,
    // A failed run reads "Open logs" (Figma 3e.4); its chat holds the run's output and failure.
    status, computer, summary, exitCode: null, open: status === "failed" ? "logs" : "chat", chatId: item.chatId,
  };
}

/** A bot routine as a schedule; null when its shape does not fit the model. */
export function scheduleFromRoutine(item: BotRoutineCenterItem, runsOn: ScheduleComputer): Schedule | null {
  const parsed = ScheduleSchema.safeParse({
    id: item.routineId, name: clip(item.proposal.name, 120), prompt: item.proposal.prompt, trigger: item.proposal.schedule,
    condition: item.requiresReview ? "waiting for your review" : null,
    target: { kind: "agent", label: clip(item.proposal.selection.model, 80), project: null }, runsOn,
    enabled: item.status === "active", pausable: true, notify: true, revision: item.revision,
    lastRun: item.lastFire ? scheduleRunFromRoutineFire(item.lastFire, item, runsOn) : null, nextAt: item.status === "active" ? item.nextFireAt : null,
    runCount: 0, savedMinutesPerWeek: 0,
  });
  return parsed.success ? parsed.data : null;
}

/** A cron job's timing as a trigger; `fallbackZone` names the server zone a job saved without one runs in. */
export function cronJobTrigger(job: CronJobView, fallbackZone: string): ScheduleTrigger {
  if (job.schedule.type === "cron") return { kind: "cron", expr: job.schedule.cron, tz: job.schedule.timezone ?? fallbackZone };
  if (job.schedule.type === "interval") return { kind: "interval", everyMs: job.schedule.intervalMs };
  return { kind: "once", at: job.schedule.at };
}

/** A recorded cron run as a schedule run. */
export function scheduleRunFromCronRun(run: CronRun, computer: ScheduleComputer): Omit<ScheduleRun, "scheduleName"> {
  return { ...run, computer };
}

/**
 * A cron job's last run: its recorded run, else what the gateway alone knows: a reminder went to its channel, or
 * (gateways before spec 2796, or without run history) the job fired with nothing recorded about what it did.
 */
function cronLastRun(job: CronJobView, computer: ScheduleComputer): Omit<ScheduleRun, "scheduleName"> | null {
  if (job.lastRun) return scheduleRunFromCronRun(job.lastRun, computer);
  if (!job.lastRunAt) return null;
  const reminder = Boolean(job.target?.channel && job.target?.chatId);
  return {
    runId: `cron-${job.id.slice(0, 50)}`, scheduleId: job.id, startedAt: job.lastRunAt, durationMs: null, status: "succeeded", computer,
    summary: reminder ? "Reminder sent" : "Fired, no run details", exitCode: null, open: "chat", chatId: null,
  };
}

/** A gateway cron job as a schedule; null when its shape does not fit the model. `nextAt` comes from the caller's clock. */
export function scheduleFromCronJob(job: CronJobView, options: { computer: ScheduleComputer; fallbackZone: string; nextAt: string | null }): Schedule | null {
  const parsed = ScheduleSchema.safeParse({
    id: job.id, name: clip(job.name, 120), prompt: clip(job.message, SCHEDULE_LIMITS.promptMax), trigger: cronJobTrigger(job, options.fallbackZone), condition: null,
    target: job.runAs ? { kind: job.runAs.kind, label: clip(job.runAs.label, 80), project: job.runAs.project } : { kind: "agent", label: "Matrix", project: null },
    runsOn: options.computer, enabled: job.paused !== true, pausable: true, notify: job.notify !== false, revision: 1,
    lastRun: cronLastRun(job, options.computer), nextAt: job.paused === true ? null : options.nextAt, runCount: 0, savedMinutesPerWeek: 0,
  });
  return parsed.success ? parsed.data : null;
}
