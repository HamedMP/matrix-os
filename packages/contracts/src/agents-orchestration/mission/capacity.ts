import { z } from "zod/v4";
import { MissionId, MissionTimestamp } from "#agents-orchestration/mission/goals";

/** Capacity and job computers (spec 2782 capacity-and-job-computers.md, Figma 85.19-85.23). */

export const ReclaimItemSchema = z.strictObject({
  id: MissionId,
  kind: z.enum(["agent_process_tree", "orphaned_dev_server", "stale_build_cache", "finished_worktree"]),
  label: z.string().max(160),
  bytes: z.number().int().nonnegative(),
  /** How to get it back: "undo: restart", "rebuilds automatically", "Trash 24h". */
  undo: z.string().max(60),
});
export type ReclaimItem = z.infer<typeof ReclaimItemSchema>;

export const ReclaimProposalSchema = z.strictObject({
  id: MissionId,
  computerId: z.string().min(1).max(128),
  computerName: z.string().max(64),
  pressure: z.enum(["warn", "critical"]),
  /** "PSI 14% · swap +2.1 GB · 1.2/16 GB free". */
  signal: z.string().max(160),
  items: z.array(ReclaimItemSchema).max(50),
  /** What cleanup never touches on this computer ("3 active agents", "2 unsaved editors"). */
  neverTouched: z.array(z.string().max(80)).max(12),
  state: z.enum(["proposed", "approved", "dismissed", "done", "undone"]),
  revision: z.number().int().nonnegative(),
});
export type ReclaimProposal = z.infer<typeof ReclaimProposalSchema>;

export const ReclaimRequestSchema = z.strictObject({
  proposalId: MissionId,
  /** A subset chosen with "Choose…"; every id must belong to the proposal. */
  itemIds: z.array(MissionId).min(1).max(50),
  baseRevision: z.number().int().nonnegative(),
});

export const JOB_COMPUTER_STATES = ["requested", "approved", "provisioning", "running", "draining", "archiving", "verified", "destroying", "destroyed", "archive_failed", "failed"] as const;
export const JobComputerStateSchema = z.enum(JOB_COMPUTER_STATES);

export const JobComputerSchema = z.strictObject({
  id: MissionId,
  goalId: MissionId,
  /** "job · ws9-race". */
  label: z.string().max(64),
  state: JobComputerStateSchema,
  archiveExpiresAt: MissionTimestamp.nullable(),
});
export type JobComputer = z.infer<typeof JobComputerSchema>;

export const PlacementRowSchema = z.strictObject({
  id: MissionId,
  /** "ws9-e2e (Playwright)". */
  label: z.string().max(80),
  /** "shell · heavy · est ~6.0 GB". */
  detail: z.string().max(120),
  computerName: z.string().max(64).nullable(),
  /** RAM in use on the target after placing; null when no computer fits. */
  loadPct: z.number().min(0).max(100).nullable(),
  /** "9.8 GB free after", "saturated · waits for room", "no computer has 7.5 GB free". */
  note: z.string().max(80),
  state: z.enum(["placed", "queued", "needs_capacity"]),
  queuePosition: z.number().int().positive().nullable(),
  eta: z.string().max(20).nullable(),
});
export type PlacementRow = z.infer<typeof PlacementRowSchema>;

export const CapacityOptionSchema = z.strictObject({
  id: MissionId,
  kind: z.enum(["job_computer", "wait", "resize"]),
  title: z.string().max(80),
  /** "~$0.09/h · ~$0.30 · auto-shutdown", "after ws9-e2e · ~25 min", "+$100/mo · restarts". */
  detail: z.string().max(120),
  recommended: z.boolean(),
});

/** Placement for a goal's jobs (85.19): each job to a computer with headroom, else queue or suggest capacity. */
export const PlacementPlanSchema = z.strictObject({
  goalId: MissionId,
  goalLabel: z.string().max(80),
  /** "est. from 12 runs". */
  basis: z.string().max(60),
  /** Headroom every placement keeps ("Keeps 20% RAM free per computer"). */
  reservePct: z.number().int().min(0).max(50),
  rows: z.array(PlacementRowSchema).max(50),
  suggestion: z.strictObject({
    jobLabel: z.string().max(80),
    /** "ws9-race needs 7.5 GB". */
    title: z.string().max(120),
    budgetLeftMinor: z.number().int().nonnegative(),
    budgetMinor: z.number().int().nonnegative(),
    options: z.array(CapacityOptionSchema).max(4),
  }).nullable(),
});
export type PlacementPlan = z.infer<typeof PlacementPlanSchema>;

export const CapacityOverviewSchema = z.strictObject({
  reclaim: z.array(ReclaimProposalSchema).max(64),
  jobComputers: z.array(JobComputerSchema).max(32),
  /** Placements paused on a pressured computer. */
  pausedComputerIds: z.array(z.string().max(128)).max(64),
  plan: PlacementPlanSchema.nullable(),
});
export type CapacityOverview = z.infer<typeof CapacityOverviewSchema>;

export const RetentionRowSchema = z.strictObject({
  what: z.string().max(80),
  where: z.string().max(80).nullable(),
  howLong: z.string().max(60),
  kept: z.boolean(),
});

/** What a temporary job computer costs and keeps, shown before creation (85.21, 85.23). */
export const JobComputerQuoteSchema = z.strictObject({
  development: z.boolean().optional(),
  quoteId: MissionId,
  goalId: MissionId,
  jobLabel: z.string().max(80),
  size: z.string().max(40),
  region: z.string().max(40),
  budgetCapMinor: z.number().int().positive(),
  autoShutdown: z.string().max(60),
  estimateMinor: z.number().int().nonnegative(),
  budgetLeftMinor: z.number().int().nonnegative(),
  retention: z.array(RetentionRowSchema).max(12),
  /** What the owner must save themselves ("downloads & files outside worktree"). */
  saveYourself: z.string().max(120),
  expiresAt: MissionTimestamp,
});
export type JobComputerQuote = z.infer<typeof JobComputerQuoteSchema>;

export const JobComputerCreateRequestSchema = z.strictObject({
  quoteId: MissionId,
  clientRequestId: z.string().uuid(),
});
