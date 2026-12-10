import { z } from "zod/v4";
import { BrainNotePathSchema, BrainNoteSchema } from "./vault.js";

export const BRAIN_CAPTURE_TEXT_MAX_BYTES = 8 * 1024;
export const BRAIN_CAPTURE_RATE_PER_MINUTE = 120;
export const BRAIN_CAPTURE_QUEUE_MAX = 200;

const encoder = new TextEncoder();

export const BrainDateSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), "invalid date");

export const BrainCaptureChannelSchema = z.enum(["overlay", "app", "chat", "telegram", "whatsapp", "share_sheet", "voice"]);
export type BrainCaptureChannel = z.infer<typeof BrainCaptureChannelSchema>;

export const BrainCaptureTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("daily") }),
  z.object({ kind: z.literal("note"), path: BrainNotePathSchema }),
  /** A task in the Todo app (A-6); the capture is also logged in today's note. */
  z.object({ kind: z.literal("todo") }),
]);
export type BrainCaptureTarget = z.infer<typeof BrainCaptureTargetSchema>;

export const BrainCaptureInputSchema = z.object({
  /** Client-made UUID, so an offline replay lands exactly once. */
  clientCaptureId: z.string().uuid(),
  text: z.string().trim().min(1).refine((value) => encoder.encode(value).byteLength <= BRAIN_CAPTURE_TEXT_MAX_BYTES, "capture too large"),
  channel: BrainCaptureChannelSchema.default("overlay"),
  target: BrainCaptureTargetSchema.default({ kind: "daily" }),
  /** The capturer's local date and time-zone offset, so "today" is their today. */
  localDate: BrainDateSchema.optional(),
  localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
});
export type BrainCaptureInput = z.input<typeof BrainCaptureInputSchema>;

export const BrainDetectionSchema = z.object({
  people: z.array(z.string().max(120)).max(20),
  tags: z.array(z.string().max(64)).max(20),
  dates: z.array(z.object({ text: z.string().max(40), date: BrainDateSchema })).max(10),
  /** Where Matrix suggests this capture goes; the daily note unless a known person is named. */
  suggestedTarget: BrainCaptureTargetSchema,
});
export type BrainDetection = z.infer<typeof BrainDetectionSchema>;

export const BrainCaptureSchema = z.object({
  id: z.string().uuid(),
  clientCaptureId: z.string().uuid(),
  status: z.enum(["saved", "undone"]),
  targetPath: BrainNotePathSchema,
  text: z.string(),
  createdAt: z.iso.datetime(),
  undoUntil: z.iso.datetime(),
  /** True when this request replayed an earlier capture instead of saving a new one. */
  replayed: z.boolean(),
});
export type BrainCapture = z.infer<typeof BrainCaptureSchema>;

export const BrainDetectRequestSchema = z.object({
  text: z.string().max(BRAIN_CAPTURE_TEXT_MAX_BYTES),
  localDate: BrainDateSchema.optional(),
});

export const BrainDailyResponseSchema = z.object({
  date: BrainDateSchema,
  path: BrainNotePathSchema,
  /** Null until the day's note is opened (POST creates it from Templates/Daily.md). */
  note: BrainNoteSchema.nullable(),
  captured: z.array(z.object({ id: z.string().uuid(), text: z.string(), createdAt: z.iso.datetime(), channel: BrainCaptureChannelSchema })).max(200),
  onThisDay: z.array(z.object({ path: BrainNotePathSchema, date: BrainDateSchema, excerpt: z.string().max(300) })).max(10),
  calendar: z.array(z.object({ id: z.string().max(128), title: z.string().max(240), startsAt: z.iso.datetime() })).max(100).optional(),
  tasks: z.array(z.object({ id: z.string().max(128), title: z.string().max(240), done: z.boolean(), sourceLabel: z.string().max(80) })).max(100).optional(),
  brief: z.object({ title: z.string().max(120), text: z.string().max(2_000), sourceLabel: z.string().max(80) }).optional(),
  /** Panels whose producers are not connected yet; the UI hides them rather than showing empty success. */
  unavailablePanels: z.array(z.enum(["calendar", "tasks", "brief"])),
});
export type BrainDailyResponse = z.infer<typeof BrainDailyResponseSchema>;
