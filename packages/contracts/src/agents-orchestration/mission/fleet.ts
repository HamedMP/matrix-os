import { z } from "zod/v4";
import { MissionId, MissionTimestamp } from "#agents-orchestration/mission/goals";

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
  /** Heavy jobs waiting while the computer is saturated ("3 queued"). */
  queuedCount: z.number().int().nonnegative(),
  /** How long CPU has been at its current level ("CPU 98% (4m)"); null when not saturated. */
  saturatedSince: MissionTimestamp.nullable(),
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
  /** Null when the provider has no weekly window ("no weekly"). */
  weeklyResetsAt: MissionTimestamp.nullable(),
  agentCount: z.number().int().nonnegative(),
  /** "runs out in about 40 min". */
  runOutEstimate: z.string().max(60).nullable(),
  observedAt: MissionTimestamp,
  stale: z.boolean(),
});
export type FleetAccount = z.infer<typeof FleetAccountSchema>;

/** One agent's share of its account over the last 5 hours (85.5 "Per agent"). */
export const FleetAgentShareSchema = z.strictObject({
  lineageId: MissionId,
  label: z.string().max(80),
  harness: z.string().max(32),
  accountId: MissionId,
  accountLabel: z.string().max(64),
  sharePct: z.number().min(0).max(100).nullable(),
  /** "1.2M tokens", "of today". */
  amount: z.string().max(40).nullable(),
});
export type FleetAgentShare = z.infer<typeof FleetAgentShareSchema>;

/** A warning at a limit with the account's pool policy (85.5 "Warnings and limits"). */
export const FleetLimitSchema = z.strictObject({
  accountId: MissionId,
  /** "Claude Max runs out in ~40m". */
  title: z.string().max(120),
  policy: z.enum(["ask", "hand_off", "stop"]),
  nodeIds: z.array(MissionId).max(10),
});
export type FleetLimit = z.infer<typeof FleetLimitSchema>;

export const FleetSnapshotSchema = z.strictObject({
  computers: z.array(FleetComputerSchema).max(64),
  accounts: z.array(FleetAccountSchema).max(32),
  /** Matrix AI credit in minor units; null when the account has none. */
  creditMinor: z.number().int().nonnegative().nullable(),
  /** The credit the fallback pool started with ("$4.20 / $10 left"). */
  creditLimitMinor: z.number().int().nonnegative().nullable(),
  agents: z.array(FleetAgentShareSchema).max(64),
  limits: z.array(FleetLimitSchema).max(8),
  warning: z.boolean(),
  observedAt: MissionTimestamp,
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
  /** "18% used · same class", "$4.20 left · DeepSeek V4.1 Flash". */
  detail: z.string().max(120),
  /** Exhausted or offline targets are listed dimmed with the reason. */
  disabledReason: z.string().max(120).nullable(),
});
export type MoveOption = z.infer<typeof MoveOptionSchema>;

export const MOVE_CARRY_KINDS = ["worktree", "brief", "handoff", "children", "rules"] as const;

/** The Move dialog (85.6): where the agent runs now, the targets, and what moves with it. */
export const MoveOptionsResponseSchema = z.strictObject({
  agentLabel: z.string().max(80),
  current: z.strictObject({
    harness: z.string().max(32),
    label: z.string().max(64),
    level: UsageLevelSchema,
    /** "96% used · resets 48m · paused". */
    detail: z.string().max(120),
  }),
  options: z.array(MoveOptionSchema).max(16),
  carries: z.array(z.strictObject({ kind: z.enum(MOVE_CARRY_KINDS), text: z.string().max(120) })).max(MOVE_CARRY_KINDS.length),
});
export type MoveOptionsResponse = z.infer<typeof MoveOptionsResponseSchema>;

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
  agentLabel: z.string().max(80),
  /** "Claude", "Codex · Pro". */
  fromLabel: z.string().max(64),
  toLabel: z.string().max(64),
  toComputerName: z.string().max(64),
  /** Size of the handoff summary once written. */
  summaryBytes: z.number().int().nonnegative().nullable(),
  approvalsReset: z.number().int().nonnegative(),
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
  /** "ws1-race · vitest in 3 worktrees". */
  detail: z.string().max(160),
  /** A computer with headroom for "Run on <computer>" (spawns only); null otherwise. */
  runOnComputerName: z.string().max(64).nullable(),
  position: z.number().int().positive(),
  estimate: z.string().max(60).nullable(),
  state: z.enum(["queued", "admitted", "started_anyway", "moved", "cancelled", "expired"]),
  queuedAt: MissionTimestamp,
});
export type HeavyQueueItem = z.infer<typeof HeavyQueueItemSchema>;

/** One lease for one local command. A retry of acquire returns the original deadline. */
export const HeavySlotInputSchema = z.strictObject({
  action: z.enum(["acquire", "renew", "release"]), requestId: z.string().uuid(), label: z.string().trim().min(1).max(120).optional(),
}).refine((value) => (value.action === "acquire") === (value.label !== undefined), "Only acquire requires a label");
export type HeavySlotInput = z.infer<typeof HeavySlotInputSchema>;
export const HeavySlotResultSchema = z.strictObject({
  requestId: z.string().uuid(), state: z.enum(["admitted", "busy", "expired", "released"]), expiresAt: z.iso.datetime().nullable(),
});
export type HeavySlotResult = z.infer<typeof HeavySlotResultSchema>;
