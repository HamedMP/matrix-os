import { z } from "zod/v4";
import { BotRoutineScheduleSchema } from "./bots/routines.js";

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
  constructor(readonly current: Schedule) { super("revision_conflict"); }
}

/** Studio Schedules and Simple mode Automations read only this (phase 1 fixtures; then the SDK). */
export interface ScheduleClient {
  list(signal?: AbortSignal): Promise<z.infer<typeof ScheduleListSchema>>;
  runs(signal?: AbortSignal): Promise<z.infer<typeof ScheduleRunListSchema>>;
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
