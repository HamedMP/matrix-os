import { z } from "zod/v4";
import { BotToolCapabilitySchema } from "#bots/broker";
import { BotBlockedReasonSchema, BotTaskStatusSchema } from "#bots/tasks";
import { RabbitApprovalReviewSchema } from "#rabbits/needs";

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

/** FR-19 selected run: one tool step. The capability ID and its effect class only, never the call's arguments. */
export const RabbitRunStepSchema = z.object({
  capability: BotToolCapabilitySchema,
  effect: z.enum(["read", "write", "send", "computer"]),
  phase: z.enum(["prepared", "dispatched", "observed_complete", "effect_unknown"]),
  at: z.iso.datetime({ offset: true }),
}).strict();
export type RabbitRunStep = z.infer<typeof RabbitRunStepSchema>;
export const RABBIT_RUN_STEPS_MAX = 100;
export const RabbitRunDetailSchema = z.object({
  run: RabbitRunSchema,
  /** Oldest first; capped at RABBIT_RUN_STEPS_MAX, with `truncated` set when the run has more. */
  steps: z.array(RabbitRunStepSchema).max(RABBIT_RUN_STEPS_MAX),
  truncated: z.boolean(),
  /** The run's unexpired pending approval. `review` is the whole action, or null when it must be reviewed in its chat. */
  approval: z.object({
    interactionId: z.string().min(1).max(80),
    chatId: z.string().min(1).max(80),
    baseRevision: z.number().int().min(0),
    review: RabbitApprovalReviewSchema.nullable(),
  }).strict().nullable(),
}).strict();
export type RabbitRunDetail = z.infer<typeof RabbitRunDetailSchema>;
export const RabbitTaskIdSchema = RabbitRunSchema.shape.taskId;
