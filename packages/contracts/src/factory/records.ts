/**
 * Factory record shapes on the wire (spec 2730 "Data model"): statuses, cost
 * basis, and the DTOs the coordinator routes return and Control Tower reads.
 * Database rows map to these in the gateway; nothing here is a row type.
 */
import { z } from "zod/v4";
import { FactoryEmployeeAvatarSchema, SignatureStyleSchema } from "./identity.js";
import { MatrixComputerRuntimeSlotSchema } from "../primitives.js";
import { FactoryErrorCodeSchema } from "./codes.js";
import { FactoryHarnessSchema, StageKind } from "./files.js";
import {
  EmployeeIdSchema, FactorySlugSchema, MessageIdSchema, QuestionIdSchema, RoleIdSchema, RunIdSchema,
  StageRunIdSchema, ThreadIdSchema,
} from "./ids.js";

export const FACTORY_LIMITS = {
  relayBodyBytes: 64 * 1024,
  eventDataBytes: 8 * 1024,
  messageBytes: 8 * 1024,
  resultBytes: 32 * 1024,
  checkOutputTailBytes: 64 * 1024,
  eventsPerRun: 1000,
  outboxRows: 1000,
  outboxDays: 7,
  triggersSeenDays: 7,
  messagesPerMinutePerThread: 30,
  undeliveredPerThread: 100,
  respondMinutes: 5,
  respondCostUsd: 1,
  relayPerMinutePerMachine: 120,
  relayTimeoutMs: 15_000,
  relayWakeTimeoutMs: 60_000,
  /** Added to the platform's relay deadline on the calling gateway, so the caller never gives up while the platform is still delivering. */
  relayClientMarginMs: 10_000,
  providerApiTimeoutMs: 10_000,
  /** Live nonces per receiver over the 10-minute TTL; past it new envelopes are refused, never evicted. */
  nonceCacheSize: 65_536,
  envelopeWindowMs: 5 * 60 * 1000,
  subscribers: 256,
  tokenCache: 64,
  threadDigestBytes: 16 * 1024,
  messageBatch: 30,
  defaultBodyLimitBytes: 16 * 1024,
  webhookBodyLimitBytes: 1024 * 1024,
  questionExpiryHours: 72,
} as const;

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/** A string capped in UTF-8 bytes (not UTF-16 units). */
export const boundedText = (maxBytes: number, minLength = 0) =>
  z.string().min(minLength).refine((value) => utf8Bytes(value) <= maxBytes, `Over ${maxBytes} bytes`);

/** JSON value capped by its serialized size. */
export const boundedJson = (maxBytes: number) =>
  z.unknown().refine((value) => {
    try {
      return value !== undefined && utf8Bytes(JSON.stringify(value)) <= maxBytes;
    } catch (error) {
      // Cycles and BigInt values throw TypeError: not JSON, so not acceptable.
      if (error instanceof TypeError) return false;
      throw error;
    }
  }, `JSON over ${maxBytes} bytes`);

export const IsoTimestampSchema = z.iso.datetime({ offset: true });

/**
 * How a cost number was produced: `metered` (Matrix AI, reconciled money),
 * `estimated` (API prices × tokens), `api_equivalent` (own subscription login:
 * what it would cost on the API, not money spent), `unknown`. Never summed across bases.
 */
export const COST_BASES = ["metered", "estimated", "api_equivalent", "unknown"] as const;
export const CostBasis = z.enum(COST_BASES);
export type CostBasis = z.infer<typeof CostBasis>;

export const RunSourceSchema = z.enum(["board", "linear", "slack", "control_tower"]);
export type RunSource = z.infer<typeof RunSourceSchema>;

export const RUN_STATUSES = ["queued", "running", "waiting_human", "waiting_ci", "paused", "done", "failed", "cancelled"] as const;
export const RunStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof RunStatusSchema>;
export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = ["queued", "running", "waiting_human", "waiting_ci", "paused"];

export const RunOutcomeSchema = z.enum(["merged_clean", "merged_rework", "closed_unmerged", "closed_by_person", "failed", "cancelled"]);
export type RunOutcome = z.infer<typeof RunOutcomeSchema>;

export const PrStateSchema = z.enum(["open", "draft", "merged", "closed"]);

export const StageRunKindSchema = z.enum(["stage", "respond"]);
export type StageRunKind = z.infer<typeof StageRunKindSchema>;

export const STAGE_RUN_STATUSES = ["queued", "dispatched", "accepted", "running", "waiting_human", "finished", "failed", "cancelled"] as const;
export const StageRunStatusSchema = z.enum(STAGE_RUN_STATUSES);
export type StageRunStatus = z.infer<typeof StageRunStatusSchema>;
/** Statuses that hold an employee's single active slot. */
export const ACTIVE_STAGE_RUN_STATUSES: readonly StageRunStatus[] = ["dispatched", "accepted", "running", "waiting_human"];

export const EmployeeStatusSchema = z.enum(["provisioning", "needs_login", "ready", "busy", "unreachable", "retired"]);
export type EmployeeStatus = z.infer<typeof EmployeeStatusSchema>;

/** `matrix_ai` (Matrix AI credits) or the harness's own login on that computer. */
export const AccessSourceSchema = z.enum(["matrix_ai", "own_login"]);
export type AccessSource = z.infer<typeof AccessSourceSchema>;

export const ThreadKindSchema = z.enum(["run", "employee"]);
export const ThreadChannelSchema = z.enum(["chat", "control_tower", "slack", "linear", "github"]);
export type ThreadChannel = z.infer<typeof ThreadChannelSchema>;
export const AgentDeliverySchema = z.enum(["pending", "typed", "respond_queued", "handled"]);
export type AgentDelivery = z.infer<typeof AgentDeliverySchema>;
export const ChannelDeliveryStateSchema = z.enum(["pending", "delivered", "failed", "uncertain", "skipped"]);
export type ChannelDeliveryState = z.infer<typeof ChannelDeliveryStateSchema>;

export const QuestionKindSchema = z.enum(["answer", "approve"]);
export const QuestionStatusSchema = z.enum(["open", "answered", "expired", "cancelled"]);

export const FactoryCommandNameSchema = z.enum(["stop", "pause", "resume", "retry", "approve", "status"]);
export type FactoryCommandName = z.infer<typeof FactoryCommandNameSchema>;

/**
 * Who wrote a thread message: a board actor (`user:`, `agent:`, `system:`,
 * `factory:`, `employee:`) or `external:<channel>:<id>` for an unmapped person.
 */
export const FactoryAuthorSchema = z.string().max(200)
  .regex(/^((user|agent|system|factory|employee):[A-Za-z0-9_.:@-]{1,190}|external:(slack|linear|github):[A-Za-z0-9_.:@-]{1,160})$/);

export const UsageTotalsSchema = z.strictObject({
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  cacheReadTokens: z.number().int().min(0),
  cacheWriteTokens: z.number().int().min(0),
  costUsd: z.number().min(0),
  costBasis: CostBasis,
});
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

export const FileVersionSummarySchema = z.strictObject({
  version: z.number().int().min(1),
  sha: z.string().regex(/^[a-f0-9]{64}$/),
  message: z.string().max(500),
  author: z.string().max(200),
  parentVersion: z.number().int().min(1).nullable(),
  createdAt: IsoTimestampSchema,
});
export type FileVersionSummary = z.infer<typeof FileVersionSummarySchema>;

export const FactoryIssueSchema = z.strictObject({
  code: z.string().max(64),
  path: z.array(z.union([z.string().max(100), z.number().int()])).max(20),
  message: z.string().max(300),
});

export const EmployeeRolePinSchema = z.strictObject({ roleId: RoleIdSchema, roleVersion: z.number().int().min(1) });

export const FactoryEmployeeSchema = z.strictObject({
  id: EmployeeIdSchema,
  name: z.string().min(1).max(60),
  runtimeSlot: MatrixComputerRuntimeSlotSchema,
  local: z.boolean(),
  accessSource: AccessSourceSchema,
  status: EmployeeStatusSchema,
  statusDetail: z.string().max(300).nullable(),
  roles: z.array(EmployeeRolePinSchema).max(16),
  currentStageRunId: StageRunIdSchema.nullable(),
  lastSeenAt: IsoTimestampSchema.nullable(),
  createdAt: IsoTimestampSchema,
  retiredAt: IsoTimestampSchema.nullable(),
  revision: z.number().int().min(1),
  /** Identity (owner edits, members read): title, bio, Linear signature style and avatar. */
  title: z.string().max(60).nullable(),
  bio: z.string().max(280).nullable(),
  signatureStyle: SignatureStyleSchema,
  avatar: FactoryEmployeeAvatarSchema,
});
export type FactoryEmployee = z.infer<typeof FactoryEmployeeSchema>;

export const FactoryRunSchema = z.strictObject({
  id: RunIdSchema,
  taskId: z.string().regex(/^task_[A-Za-z0-9_-]{1,128}$/),
  taskKey: z.string().max(24).nullable(),
  title: z.string().max(160),
  factoryId: FactorySlugSchema,
  factoryVersion: z.number().int().min(1),
  source: RunSourceSchema,
  status: RunStatusSchema,
  currentStage: z.string().max(32).nullable(),
  /** The current stage's kind; custom ids such as `qa` say nothing about it. Absent from older stores. */
  currentStageKind: StageKind.nullable().optional(),
  failureCode: FactoryErrorCodeSchema.nullable(),
  branch: z.string().max(200).nullable(),
  prNumber: z.number().int().positive().nullable(),
  prUrl: z.string().max(500).nullable(),
  prState: PrStateSchema.nullable(),
  outcome: RunOutcomeSchema.nullable(),
  usage: UsageTotalsSchema,
  interventions: z.number().int().min(0),
  createdAt: IsoTimestampSchema,
  startedAt: IsoTimestampSchema.nullable(),
  prOpenedAt: IsoTimestampSchema.nullable(),
  finishedAt: IsoTimestampSchema.nullable(),
  mergedAt: IsoTimestampSchema.nullable(),
  revision: z.number().int().min(1),
});
export type FactoryRun = z.infer<typeof FactoryRunSchema>;

export const FactoryStageRunSchema = z.strictObject({
  id: StageRunIdSchema,
  runId: RunIdSchema.nullable(),
  stageId: z.string().max(32),
  stageKind: StageKind.nullable(),
  kind: StageRunKindSchema,
  attempt: z.number().int().min(1),
  employeeId: EmployeeIdSchema.nullable(),
  roleId: RoleIdSchema.nullable(),
  roleVersion: z.number().int().min(1).nullable(),
  harness: FactoryHarnessSchema.nullable(),
  model: z.string().max(160).nullable(),
  accessSource: AccessSourceSchema.nullable(),
  status: StageRunStatusSchema,
  failureCode: FactoryErrorCodeSchema.nullable(),
  usage: UsageTotalsSchema,
  startedAt: IsoTimestampSchema.nullable(),
  finishedAt: IsoTimestampSchema.nullable(),
});
export type FactoryStageRun = z.infer<typeof FactoryStageRunSchema>;

export const FactoryRunEventSchema = z.strictObject({
  runId: RunIdSchema,
  seq: z.number().int().min(1),
  stageRunId: StageRunIdSchema.nullable(),
  type: z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/),
  at: IsoTimestampSchema,
  data: boundedJson(FACTORY_LIMITS.eventDataBytes),
});
export type FactoryRunEvent = z.infer<typeof FactoryRunEventSchema>;

export const FactoryThreadSchema = z.strictObject({
  id: ThreadIdSchema,
  kind: ThreadKindSchema,
  runId: RunIdSchema.nullable(),
  employeeId: EmployeeIdSchema.nullable(),
  chatId: z.string().regex(/^chat_[A-Za-z0-9_-]{1,128}$/).nullable(),
  channels: z.array(ThreadChannelSchema).max(5),
  createdAt: IsoTimestampSchema,
});
export type FactoryThread = z.infer<typeof FactoryThreadSchema>;

export const FactoryThreadMessageSchema = z.strictObject({
  id: MessageIdSchema,
  threadId: ThreadIdSchema,
  seq: z.number().int().min(1),
  author: FactoryAuthorSchema,
  authorName: z.string().max(120).nullable(),
  member: z.boolean(),
  channel: ThreadChannelSchema,
  body: boundedText(FACTORY_LIMITS.messageBytes),
  command: FactoryCommandNameSchema.nullable(),
  questionId: QuestionIdSchema.nullable(),
  agentDelivery: AgentDeliverySchema.nullable(),
  deliveries: z.partialRecord(ThreadChannelSchema, ChannelDeliveryStateSchema),
  createdAt: IsoTimestampSchema,
});
export type FactoryThreadMessage = z.infer<typeof FactoryThreadMessageSchema>;

export const FactoryQuestionSchema = z.strictObject({
  id: QuestionIdSchema,
  runId: RunIdSchema,
  stageRunId: StageRunIdSchema.nullable(),
  kind: QuestionKindSchema,
  prompt: boundedText(4096, 1),
  options: z.array(z.string().min(1).max(120)).max(8),
  status: QuestionStatusSchema,
  answer: z.string().max(4096).nullable(),
  answeredVia: ThreadChannelSchema.nullable(),
  answeredBy: FactoryAuthorSchema.nullable(),
  createdAt: IsoTimestampSchema,
  answeredAt: IsoTimestampSchema.nullable(),
  revision: z.number().int().min(1),
});
export type FactoryQuestion = z.infer<typeof FactoryQuestionSchema>;

/** Cost per merged PR is reported per basis, never summed across bases. */
export const FactoryMetricsSchema = z.strictObject({
  factoryId: FactorySlugSchema.nullable(),
  windowDays: z.number().int().min(1).max(90),
  runs: z.number().int().min(0),
  mergedClean: z.number().int().min(0),
  mergedRework: z.number().int().min(0),
  closedUnmerged: z.number().int().min(0),
  mergedCleanRate: z.number().min(0).max(1).nullable(),
  costPerMergedPr: z.array(z.strictObject({ basis: CostBasis, costUsd: z.number().min(0), mergedPrs: z.number().int().min(0) })).max(4),
  assignToPrMedianMinutes: z.number().min(0).nullable(),
  cycleTimeMedianMinutes: z.number().min(0).nullable(),
  interventionsPerRun: z.number().min(0).nullable(),
});
export type FactoryMetrics = z.infer<typeof FactoryMetricsSchema>;
