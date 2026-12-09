import { z } from "zod/v4";
import { MissionId, MissionTimestamp } from "./goals.js";

/** Fleet strip and drawer (85.1, 85.5), Move (85.6, 85.7) and the heavy-job queue (85.10). */

export const UsageLevelSchema = z.enum(["ok", "warn", "critical", "out"]);
export type UsageLevel = z.infer<typeof UsageLevelSchema>;

export const ComputerHealthStateSchema = z.enum(["ok", "busy", "saturated", "offline"]);
export type ComputerHealthState = z.infer<typeof ComputerHealthStateSchema>;

export const FleetComputerSchema = z.strictObject({
  computerId: z.string().min(1).max(128),
  name: z.string().max(64),
  state: ComputerHealthStateSchema,
  /** Null reads "load unknown", never 0. */
  cpuPct: z.number().min(0).max(100).nullable(),
  ramPct: z.number().min(0).max(100).nullable(),
  lastSeenAt: MissionTimestamp.nullable(),
});
export type FleetComputer = z.infer<typeof FleetComputerSchema>;

export const FleetAccountSchema = z.strictObject({
  accountId: MissionId,
  harness: z.string().max(32),
  label: z.string().max(64),
  level: UsageLevelSchema,
  /** Used share of the 5 h and weekly windows; null when the provider did not report. */
  fiveHourPct: z.number().min(0).max(100).nullable(),
  weeklyPct: z.number().min(0).max(100).nullable(),
  resetsAt: MissionTimestamp.nullable(),
  agentCount: z.number().int().nonnegative(),
  /** "runs out in about 40 min". */
  runOutEstimate: z.string().max(60).nullable(),
  observedAt: MissionTimestamp,
  stale: z.boolean(),
});
export type FleetAccount = z.infer<typeof FleetAccountSchema>;

export const FleetSnapshotSchema = z.strictObject({
  computers: z.array(FleetComputerSchema).max(64),
  accounts: z.array(FleetAccountSchema).max(32),
  /** Matrix AI credit in minor units; null when the account has none. */
  creditMinor: z.number().int().nonnegative().nullable(),
  warning: z.boolean(),
});
export type FleetSnapshot = z.infer<typeof FleetSnapshotSchema>;

export const MOVE_STATES = ["requested", "summarizing", "approvals_cancelled", "starting", "verifying", "stopping_old", "done", "failed", "cancelled"] as const;
export const MoveStateSchema = z.enum(MOVE_STATES);
export type MoveState = z.infer<typeof MoveStateSchema>;

export const MoveTargetSchema = z.strictObject({ harness: z.string().max(32), accountId: MissionId });

export const MoveOptionSchema = z.strictObject({
  target: MoveTargetSchema,
  label: z.string().max(64),
  computerName: z.string().max(64),
  usageLeftPct: z.number().min(0).max(100).nullable(),
  recommended: z.boolean(),
  /** Exhausted or offline targets are listed dimmed with the reason. */
  disabledReason: z.string().max(120).nullable(),
});
export type MoveOption = z.infer<typeof MoveOptionSchema>;

export const MoveRequestSchema = z.strictObject({
  nodeIds: z.array(MissionId).min(1).max(10),
  to: MoveTargetSchema,
  /** Also set the pool policy to Hand off. */
  setPoolPolicyHandOff: z.boolean().default(false),
  clientRequestId: z.string().uuid(),
});
export type MoveRequest = z.input<typeof MoveRequestSchema>;

export const MoveSchema = z.strictObject({
  id: MissionId,
  nodeId: MissionId,
  newNodeId: MissionId.nullable(),
  from: MoveTargetSchema,
  to: MoveTargetSchema,
  initiator: z.enum(["owner", "pool_policy"]),
  state: MoveStateSchema,
  /** Generic reason, e.g. "Codex is signed out on build-server. Nothing moved". */
  error: z.string().max(200).nullable(),
  revision: z.number().int().nonnegative(),
  createdAt: MissionTimestamp,
  finishedAt: MissionTimestamp.nullable(),
});
export type Move = z.infer<typeof MoveSchema>;

export const HeavyQueueItemSchema = z.strictObject({
  id: MissionId,
  computerId: z.string().min(1).max(128),
  kind: z.enum(["spawn", "race_test", "test_command", "command"]),
  label: z.string().max(120),
  position: z.number().int().positive(),
  estimate: z.string().max(60).nullable(),
  state: z.enum(["queued", "admitted", "started_anyway", "moved", "cancelled", "expired"]),
  queuedAt: MissionTimestamp,
});
export type HeavyQueueItem = z.infer<typeof HeavyQueueItemSchema>;
