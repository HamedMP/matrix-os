import { z } from "zod/v4";
import { MissionId, MissionTimestamp } from "./goals.js";

/** Capacity and job computers (spec 2782 capacity-and-job-computers.md, Figma 85.19-85.23). */

export const ReclaimItemSchema = z.strictObject({
  id: MissionId,
  kind: z.enum(["agent_process_tree", "orphaned_dev_server", "stale_build_cache", "finished_worktree"]),
  label: z.string().max(160),
  bytes: z.number().int().nonnegative(),
});

export const ReclaimProposalSchema = z.strictObject({
  id: MissionId,
  computerId: z.string().min(1).max(128),
  computerName: z.string().max(64),
  pressure: z.enum(["warn", "critical"]),
  items: z.array(ReclaimItemSchema).max(50),
  state: z.enum(["proposed", "approved", "dismissed", "done", "undone"]),
});
export type ReclaimProposal = z.infer<typeof ReclaimProposalSchema>;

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

export const CapacityOverviewSchema = z.strictObject({
  reclaim: z.array(ReclaimProposalSchema).max(64),
  jobComputers: z.array(JobComputerSchema).max(32),
  /** Placements paused on a pressured computer. */
  pausedComputerIds: z.array(z.string().max(128)).max(64),
});
export type CapacityOverview = z.infer<typeof CapacityOverviewSchema>;
