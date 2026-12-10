/** Request schemas for the `/api/cron` routes. */
import cron from "node-cron";
import { z } from "zod/v4";
import type { ChannelId } from "../channels/types.js";
import { CRON_TIMEZONE_MAX_LENGTH, isValidCronTimezone } from "./types.js";

const CRON_TARGET_CHANNELS = ["telegram", "whatsapp", "discord", "slack", "push", "voice"] as const satisfies readonly ChannelId[];

/** setTimeout overflows above this, which would turn a long interval into a tight loop. */
const MAX_TIMER_MS = 2_147_483_647;

const cronScheduleSchema = z.strictObject({
  type: z.literal("cron"),
  cron: z.string().min(1).max(128).refine((expression) => cron.validate(expression)),
  timezone: z.string().max(CRON_TIMEZONE_MAX_LENGTH).refine(isValidCronTimezone).optional(),
});

const intervalScheduleSchema = z.strictObject({
  type: z.literal("interval"),
  intervalMs: z.number().int().min(1_000).max(MAX_TIMER_MS),
});

const onceScheduleSchema = z.strictObject({
  type: z.literal("once"),
  at: z.string().min(1).max(64).refine((at) => Number.isFinite(Date.parse(at))),
});

export const CreateCronJobBodySchema = z.strictObject({
  name: z.string().min(1).max(200),
  message: z.string().min(1).max(20_000),
  schedule: z.discriminatedUnion("type", [cronScheduleSchema, intervalScheduleSchema, onceScheduleSchema]),
  target: z.strictObject({
    channel: z.enum(CRON_TARGET_CHANNELS).optional(),
    chatId: z.string().min(1).max(256).optional(),
  }).optional(),
  /** Notify the owner when a run fails; new jobs default to on. */
  notify: z.boolean().optional(),
  /** Display metadata for Studio (spec 2796); the channel target above is unrelated. */
  runAs: z.strictObject({
    kind: z.enum(["agent", "rabbit", "shell"]),
    label: z.string().trim().min(1).max(80),
    project: z.string().trim().max(80).nullable(),
  }).optional(),
});

export const PatchCronJobBodySchema = z.strictObject({
  paused: z.boolean().optional(),
  notify: z.boolean().optional(),
}).refine((body) => body.paused !== undefined || body.notify !== undefined);

/** An agent run is a paid kernel turn, so agent jobs fire at most once a minute. */
export const AGENT_CRON_MIN_INTERVAL_MS = 60_000;

/** False for timing an agent job may not use: intervals under a minute, or cron expressions with a seconds field. */
export function agentCronScheduleAllowed(schedule: z.infer<typeof CreateCronJobBodySchema>["schedule"]): boolean {
  if (schedule.type === "interval") return schedule.intervalMs >= AGENT_CRON_MIN_INTERVAL_MS;
  if (schedule.type === "cron") return schedule.cron.trim().split(/\s+/).length <= 5;
  return true;
}

/** Job ids are generated UUIDs or the kernel's `cron_<hex>` ids. */
export const CronJobIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
