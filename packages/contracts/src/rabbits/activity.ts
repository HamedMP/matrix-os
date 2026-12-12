import { z } from "zod/v4";
import { BotBlockedReasonSchema, BotTaskStatusSchema } from "#bots/tasks";

/** 3d.3 run history row: started, took, trigger, result. IDs and allowlisted state only. */
export const RabbitRunSchema = z.object({
  taskId: z.string().regex(/^task_[a-z0-9]{8,64}$/),
  startedAt: z.iso.datetime({ offset: true }),
  /** Active milliseconds; null while it has not run. */
  tookMs: z.number().int().min(0).nullable(),
  trigger: z.enum(["chat", "schedule", "hand_off"]),
  status: BotTaskStatusSchema,
  blockedReason: BotBlockedReasonSchema.optional(),
  /** A pending approval for this run (FR-19 "any pending approval"). */
  pendingApproval: z.boolean(),
}).strict();
export type RabbitRun = z.infer<typeof RabbitRunSchema>;

export const RABBIT_ACTIVITY_PAGE = 50;
export const RabbitActivityQuerySchema = z.object({
  cursor: z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).strict();
export const RabbitActivityResponseSchema = z.object({
  runs: z.array(RabbitRunSchema).max(RABBIT_ACTIVITY_PAGE),
  nextCursor: z.string().max(512).nullable(),
}).strict();
