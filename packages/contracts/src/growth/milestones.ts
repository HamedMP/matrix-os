import { z } from "zod/v4";

/**
 * Owner milestones (spec 2793 R-ACT-1..6, §6). The gateway reports them to the
 * platform through a durable outbox; the platform decides `firstTime` with one
 * `INSERT … ON CONFLICT … RETURNING (xmax = 0)`.
 */
export const MILESTONES = [
  "computer_ready", "agent_started", "agent_task_completed", "activated", "active_day", "week2_return",
  "run_shared", "referral_signup", "chats_imported",
] as const;
export const MilestoneSchema = z.enum(MILESTONES);
export type Milestone = z.infer<typeof MilestoneSchema>;

/** Milestones a runtime may report; `activated` and `week2_return` are derived by the platform. */
export const REPORTABLE_MILESTONES = ["agent_started", "agent_task_completed", "active_day", "run_shared", "chats_imported"] as const;
export const ReportableMilestoneSchema = z.enum(REPORTABLE_MILESTONES);

/** R-ACT-2: the harness, from the agent detection cache. */
export const HARNESS_IDS = ["opencode", "claude", "codex", "pi", "hermes", "antigravity", "other"] as const;
export const HarnessIdSchema = z.enum(HARNESS_IDS);
export type HarnessId = z.infer<typeof HarnessIdSchema>;

export const RUN_REF_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const RunRefSchema = z.string().regex(RUN_REF_PATTERN);

export const MilestoneReportSchema = z.strictObject({
  milestone: ReportableMilestoneSchema,
  /** Dedupe key with `milestone`: a terminal tab turn, a Chat run, or a UTC day. */
  runRef: RunRefSchema,
  harness: HarnessIdSchema.optional(),
  /** When it happened on the computer (ISO). The platform bounds it to its own clock. */
  occurredAt: z.iso.datetime(),
  /** Turn length in seconds, for time-to-first-task (counts only, no content). */
  durationSeconds: z.number().int().min(0).max(86_400 * 7).optional(),
});
export type MilestoneReport = z.infer<typeof MilestoneReportSchema>;

export const MilestoneReportResponseSchema = z.strictObject({
  milestone: ReportableMilestoneSchema,
  firstTime: z.boolean(),
  /** True only on the report that made this owner activated (the celebration's trigger). */
  activated: z.boolean(),
  count: z.number().int().min(1),
});
export type MilestoneReportResponse = z.infer<typeof MilestoneReportResponseSchema>;

/** A confirmed report as surfaces see it in `growth.milestone` frames. */
export const MilestoneEventSchema = z.strictObject({
  milestone: MilestoneSchema,
  runRef: RunRefSchema,
  harness: HarnessIdSchema.optional(),
  firstTime: z.boolean(),
  activated: z.boolean(),
  occurredAt: z.iso.datetime(),
  confirmedAt: z.iso.datetime(),
  durationSeconds: z.number().int().min(0).max(86_400 * 7).optional(),
});
export type MilestoneEvent = z.infer<typeof MilestoneEventSchema>;

export const OwnerMilestoneSchema = z.strictObject({
  milestone: MilestoneSchema,
  firstAt: z.iso.datetime(),
  lastAt: z.iso.datetime(),
  count: z.number().int().min(1),
  harness: HarnessIdSchema.nullable(),
  firstDurationSeconds: z.number().int().min(0).max(86_400 * 7).nullable(),
});
export type OwnerMilestone = z.infer<typeof OwnerMilestoneSchema>;
export const OwnerMilestonesSchema = z.strictObject({ milestones: z.array(OwnerMilestoneSchema).max(32) });

export const MilestoneListSchema = z.strictObject({
  milestones: z.array(OwnerMilestoneSchema).max(32),
  recentConfirmations: z.array(MilestoneEventSchema).max(64).optional(),
  /** Reports still waiting for the platform (platform unreachable: the celebration waits). */
  pending: z.number().int().min(0).max(256),
});
export type MilestoneList = z.infer<typeof MilestoneListSchema>;

/** 81.5: the confirmed, not yet celebrated activation; null when there is none. */
export const CelebrationResponseSchema = z.strictObject({
  celebration: MilestoneEventSchema.nullable(),
});
export type CelebrationResponse = z.infer<typeof CelebrationResponseSchema>;

export const HARNESS_LABELS: Record<HarnessId, string> = {
  opencode: "OpenCode", claude: "Claude Code", codex: "Codex", pi: "Pi", hermes: "Hermes", antigravity: "Antigravity",
  other: "Your agent",
};
