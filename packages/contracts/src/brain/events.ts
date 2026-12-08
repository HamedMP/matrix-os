import { z } from "zod/v4";
import { BrainCaptureChannelSchema } from "./capture.js";
import { BrainOnboardingStageSchema } from "./onboarding.js";
import { BrainEtagSchema, BrainNotePathSchema } from "./vault.js";

export const BRAIN_EVENT_HEARTBEAT_MS = 15_000;
export const BRAIN_EVENT_PAYLOAD_MAX_BYTES = 4096;

import { BrainSourceKindSchema, BrainSourceStatusSchema } from "./sources.js";

const seq = z.string().regex(/^\d{1,19}$/);

export const BrainNoteChangedEventSchema = z.object({
  type: z.literal("brain.note.changed"),
  seq,
  at: z.iso.datetime(),
  payload: z.object({
    path: BrainNotePathSchema,
    change: z.enum(["created", "updated", "deleted", "restored"]),
    etag: BrainEtagSchema.nullable(),
  }),
});

export const BrainPausedEventSchema = z.object({
  type: z.literal("brain.paused"),
  seq,
  at: z.iso.datetime(),
  payload: z.object({ paused: z.boolean(), revision: z.number().int().positive() }),
});

/** Learned entities changed (7B-L2): kinds and counts only, so views refresh without ids or content. */
export const BrainEntityChangedEventSchema = z.object({
  type: z.literal("brain.entity.changed"),
  seq,
  at: z.iso.datetime(),
  payload: z.object({
    kind: z.enum(["person", "subscription", "important_date", "recurring"]),
    change: z.enum(["learned", "confirmed", "dismissed", "updated"]),
    count: z.number().int().positive().max(100_000),
  }),
});

export const BrainSourceStatusEventSchema = z.object({
  type: z.literal("brain.source.status"),
  seq,
  at: z.iso.datetime(),
  payload: z.object({
    kind: BrainSourceKindSchema, status: BrainSourceStatusSchema,
    items: z.number().int().nonnegative(), discovered: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
  }),
});

export const BrainOnboardingStageEventSchema = z.object({
  type: z.literal("brain.onboarding.stage"),
  seq,
  at: z.iso.datetime(),
  payload: z.strictObject({ sessionId: z.uuid(), stage: BrainOnboardingStageSchema, revision: z.number().int().positive() }),
});

export const BrainCaptureSavedEventSchema = z.object({
  type: z.literal("brain.capture.saved"),
  seq,
  at: z.iso.datetime(),
  payload: z.strictObject({ captureId: z.uuid(), channel: BrainCaptureChannelSchema }),
});

export const BrainEventSchema = z.discriminatedUnion("type", [
  BrainNoteChangedEventSchema, BrainPausedEventSchema, BrainEntityChangedEventSchema,
  BrainSourceStatusEventSchema, BrainOnboardingStageEventSchema, BrainCaptureSavedEventSchema,
]);
export type BrainEvent = z.infer<typeof BrainEventSchema>;
export type BrainEventType = BrainEvent["type"];

/** S5 cursor convention: `after` is the last seq the client saw. */
export const BrainEventsQuerySchema = z.object({ after: seq.optional() });

/** Control frames on the stream besides events. */
export const BrainStreamControlSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heartbeat"), at: z.iso.datetime() }),
  z.object({ type: z.literal("resync_required") }),
  z.object({ type: z.literal("shutdown") }),
]);
export type BrainStreamControl = z.infer<typeof BrainStreamControlSchema>;
