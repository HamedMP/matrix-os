/**
 * Relay messages between the coordinator (main computer) and runners
 * (employee computers), plus provider events the platform forwards to the
 * coordinator (spec 2730 "Stage engine", "Runner", "Platform pieces").
 * One discriminated union on `type`; the serialized message is ≤ 64 KiB.
 */
import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "../primitives.js";
import { FactoryErrorCodeSchema } from "./codes.js";
import { FACTORY_FILE_LIMITS, FactoryHarnessSchema, FactoryPrConventionsSchema } from "./files.js";
import {
  EmployeeIdSchema, FactorySlugSchema, GitRefSchema, GithubRepoSchema, MessageIdSchema, QuestionIdSchema, RoleIdSchema,
  RunIdSchema, StageRunIdSchema, ThreadIdSchema,
} from "./ids.js";
import {
  AccessSourceSchema, CostBasis, EmployeeStatusSchema, FACTORY_LIMITS, IsoTimestampSchema, QuestionKindSchema,
  ThreadChannelSchema, boundedJson, boundedText, utf8Bytes,
} from "./records.js";

const TaskIdSchema = z.string().regex(/^task_[A-Za-z0-9_-]{1,128}$/);

/** The role content and version a stage runs with (pinned per employee). */
export const RelayRoleSchema = z.strictObject({
  id: RoleIdSchema,
  version: z.number().int().min(1),
  /** The full role file (front matter + instructions). */
  content: boundedText(FACTORY_FILE_LIMITS.roleBytes, 1),
});

export const RelayCardSchema = z.strictObject({
  taskId: TaskIdSchema,
  key: z.string().max(24).nullable(),
  title: z.string().min(1).max(160),
  /** Card description, truncated by the coordinator to fit the relay limit. */
  description: boundedText(16 * 1024),
  url: z.string().max(500).nullable(),
  linearIdentifier: z.string().regex(/^[A-Z]{2,10}-[0-9]{1,7}$/).nullable(),
  linearUrl: z.string().max(500).nullable(),
});

/** A thread message handed to an agent; non-members are labelled by the runner. */
export const RelayThreadMessageSchema = z.strictObject({
  messageId: MessageIdSchema,
  authorName: z.string().min(1).max(120),
  channel: ThreadChannelSchema,
  member: z.boolean(),
  body: boundedText(FACTORY_LIMITS.messageBytes, 1),
  at: IsoTimestampSchema,
});
export type RelayThreadMessage = z.infer<typeof RelayThreadMessageSchema>;

const StageBudgetsSchema = z.strictObject({
  maxStageMinutes: z.number().int().min(1).max(720),
  maxCostUsd: z.number().min(0).max(1000),
  maxTurns: z.number().int().min(0).max(10),
  stallMinutes: z.number().int().min(1).max(120),
});

// ---------------------------------------------------------------------------
// Coordinator → runner.

export const StageDispatchMessageSchema = z.strictObject({
  type: z.literal("stage.dispatch"),
  stageRunId: StageRunIdSchema,
  runId: RunIdSchema,
  threadId: ThreadIdSchema,
  employeeId: EmployeeIdSchema,
  factoryId: FactorySlugSchema,
  factoryVersion: z.number().int().min(1),
  stageId: z.string().max(32),
  stageKind: z.enum(["implement", "review", "checks"]),
  attempt: z.number().int().min(1).max(20),
  role: RelayRoleSchema.nullable(),
  harness: FactoryHarnessSchema.nullable(),
  model: z.string().max(160).nullable(),
  accessSource: AccessSourceSchema,
  repo: GithubRepoSchema,
  baseRef: GitRefSchema,
  /** The run's branch; null on the first implement (the runner names it `factory/<run-id>-<slug>`). */
  branch: GitRefSchema.nullable(),
  prNumber: z.number().int().positive().nullable(),
  card: RelayCardSchema,
  threadDigest: boundedText(FACTORY_LIMITS.threadDigestBytes),
  /** Prior results: review findings, a CI log tail, review comments, rework messages. */
  prior: boundedJson(32 * 1024),
  budgets: StageBudgetsSchema,
  options: z.strictObject({
    /** Checks stage only: the owner's command, exactly as written in the factory file. */
    command: z.string().min(1).max(FACTORY_FILE_LIMITS.command).optional(),
    /** Review stage only. */
    reviewRound: z.number().int().min(1).max(10).optional(),
    maxRounds: z.number().int().min(1).max(10).optional(),
    /** Implement stage only: PR conventions from the factory file. */
    pr: FactoryPrConventionsSchema.optional(),
    runUrl: z.string().max(500).optional(),
  }),
});

export const StageMessageMessageSchema = z.strictObject({
  type: z.literal("stage.message"),
  stageRunId: StageRunIdSchema,
  runId: RunIdSchema.nullable(),
  /** Batched in order; typed into the live session as one delivery. */
  messages: z.array(RelayThreadMessageSchema).min(1).max(FACTORY_LIMITS.messageBatch),
});

export const StageCancelMessageSchema = z.strictObject({
  type: z.literal("stage.cancel"),
  stageRunId: StageRunIdSchema,
  runId: RunIdSchema.nullable(),
  reason: FactoryErrorCodeSchema,
});

export const RespondDispatchMessageSchema = z.strictObject({
  type: z.literal("respond.dispatch"),
  /** A `stg_` id of kind `respond`. */
  stageRunId: StageRunIdSchema,
  runId: RunIdSchema.nullable(),
  threadId: ThreadIdSchema,
  employeeId: EmployeeIdSchema,
  role: RelayRoleSchema.nullable(),
  harness: FactoryHarnessSchema.nullable(),
  model: z.string().max(160).nullable(),
  accessSource: AccessSourceSchema,
  repo: GithubRepoSchema.nullable(),
  branch: GitRefSchema.nullable(),
  card: RelayCardSchema.nullable(),
  threadDigest: boundedText(FACTORY_LIMITS.threadDigestBytes),
  prior: boundedJson(16 * 1024),
  messages: z.array(RelayThreadMessageSchema).min(1).max(FACTORY_LIMITS.messageBatch),
  /** Always 5 minutes and $1 in Phase 1. */
  budgets: z.strictObject({ maxMinutes: z.number().int().min(1).max(5), maxCostUsd: z.number().min(0).max(1) }),
});

export const EmployeeStatusRequestMessageSchema = z.strictObject({
  type: z.literal("employee.status.request"),
  employeeId: EmployeeIdSchema,
});

// ---------------------------------------------------------------------------
// Runner → coordinator.

/** Actions a respond step may return (spec "Talking to employees" 3). */
export const RespondActionSchema = z.enum(["none", "rework", "answer", "pause", "resume", "cancel"]);
export type RespondAction = z.infer<typeof RespondActionSchema>;

export const StageEventBodySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("accepted") }),
  z.strictObject({ kind: z.literal("started"), terminalRef: z.string().max(300).nullable() }),
  z.strictObject({ kind: z.literal("progress"), summary: boundedText(2000, 1) }),
  z.strictObject({
    kind: z.literal("usage"),
    inputTokens: z.number().int().min(0), outputTokens: z.number().int().min(0),
    cacheReadTokens: z.number().int().min(0), cacheWriteTokens: z.number().int().min(0),
    costUsd: z.number().min(0), costBasis: CostBasis,
  }),
  z.strictObject({
    kind: z.literal("pr_opened"), prNumber: z.number().int().positive(), prUrl: z.url().max(500),
    branch: GitRefSchema, headSha: z.string().regex(/^[a-f0-9]{40}$/),
  }),
  z.strictObject({
    kind: z.literal("review_round"), round: z.number().int().min(1).max(10),
    findings: z.number().int().min(0), blocking: z.number().int().min(0), summary: boundedText(4000),
  }),
  z.strictObject({ kind: z.literal("reply"), body: boundedText(FACTORY_LIMITS.messageBytes, 1), replyTo: MessageIdSchema.nullable() }),
  z.strictObject({
    kind: z.literal("ask"), questionKind: QuestionKindSchema, prompt: boundedText(4096, 1),
    options: z.array(z.string().min(1).max(120)).max(8),
  }),
  z.strictObject({
    kind: z.literal("finished"),
    /** Validated against the role's `output` by the runner; ≤ 32 KiB. Respond steps carry `{ reply, action }`. */
    result: boundedJson(FACTORY_LIMITS.resultBytes),
  }),
  z.strictObject({ kind: z.literal("failed"), code: FactoryErrorCodeSchema, retryable: z.boolean() }),
  /** Thread messages the runner accepted for the stage but never typed before it ended; they go back to pending. */
  z.strictObject({ kind: z.literal("messages_untyped"), messageIds: z.array(MessageIdSchema).min(1).max(100) }),
]);
export type StageEventBody = z.infer<typeof StageEventBodySchema>;
export type StageEventKind = StageEventBody["kind"];

export const StageEventMessageSchema = z.strictObject({
  type: z.literal("stage.event"),
  stageRunId: StageRunIdSchema,
  runId: RunIdSchema.nullable(),
  employeeId: EmployeeIdSchema,
  /** Per stage run, from 1, strictly increasing; the coordinator applies each seq once and in order. */
  seq: z.number().int().min(1).max(1_000_000),
  at: IsoTimestampSchema,
  event: StageEventBodySchema,
});

/** Result of a respond step (`finished.result`). */
export const RespondResultSchema = z.strictObject({
  reply: boundedText(FACTORY_LIMITS.messageBytes, 1),
  action: RespondActionSchema,
  answer: z.string().max(4096).optional(),
  questionId: QuestionIdSchema.optional(),
});
export type RespondResult = z.infer<typeof RespondResultSchema>;

export const EmployeeStatusMessageSchema = z.strictObject({
  type: z.literal("employee.status"),
  employeeId: EmployeeIdSchema,
  slot: MatrixComputerRuntimeSlotSchema,
  status: EmployeeStatusSchema,
  activeStageRunId: StageRunIdSchema.nullable(),
  /** Harnesses installed and logged in on this computer. */
  harnesses: z.array(z.strictObject({ harness: FactoryHarnessSchema, installed: z.boolean(), loggedIn: z.boolean() })).max(8),
  at: IsoTimestampSchema,
});

// ---------------------------------------------------------------------------
// Platform → coordinator: provider events (payloads validated by their adapters).

const ProviderEventKindSchema = z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/);
const ProviderPayloadSchema = z.record(z.string(), z.unknown());

export const LinearEventMessageSchema = z.strictObject({
  type: z.literal("linear.event"),
  eventId: z.string().min(1).max(128),
  kind: ProviderEventKindSchema,
  organizationId: z.string().min(1).max(128),
  receivedAt: IsoTimestampSchema,
  payload: ProviderPayloadSchema,
});

export const SlackEventMessageSchema = z.strictObject({
  type: z.literal("slack.event"),
  eventId: z.string().min(1).max(128),
  kind: ProviderEventKindSchema,
  teamId: z.string().regex(/^[TE][A-Z0-9]{8,14}$/),
  channel: z.string().regex(/^[CG][A-Z0-9]{8,14}$/),
  receivedAt: IsoTimestampSchema,
  payload: ProviderPayloadSchema,
});

export const GITHUB_FACTORY_EVENTS = [
  "pull_request", "pull_request_review", "pull_request_review_comment", "issue_comment", "check_run", "check_suite",
] as const;
export const GithubEventMessageSchema = z.strictObject({
  type: z.literal("github.event"),
  deliveryId: z.string().min(1).max(128),
  event: z.enum(GITHUB_FACTORY_EVENTS),
  repo: GithubRepoSchema,
  receivedAt: IsoTimestampSchema,
  payload: ProviderPayloadSchema,
});

// ---------------------------------------------------------------------------

const FactoryRelayMessageUnion = z.discriminatedUnion("type", [
  StageDispatchMessageSchema,
  StageMessageMessageSchema,
  StageCancelMessageSchema,
  RespondDispatchMessageSchema,
  EmployeeStatusRequestMessageSchema,
  StageEventMessageSchema,
  EmployeeStatusMessageSchema,
  LinearEventMessageSchema,
  SlackEventMessageSchema,
  GithubEventMessageSchema,
]);

/** Every relay message; rejects unknown `type` and anything over 64 KiB serialized. */
export const FactoryRelayMessageSchema = FactoryRelayMessageUnion.superRefine((message, ctx) => {
  if (utf8Bytes(JSON.stringify(message)) > FACTORY_LIMITS.relayBodyBytes) {
    ctx.addIssue({ code: "custom", path: [], message: "Relay message is over 64 KiB" });
  }
});
export type FactoryRelayMessage = z.infer<typeof FactoryRelayMessageUnion>;
export type FactoryRelayMessageType = FactoryRelayMessage["type"];
export type FactoryRelayMessageOf<T extends FactoryRelayMessageType> = Extract<FactoryRelayMessage, { type: T }>;

export const FACTORY_RELAY_MESSAGE_TYPES = FactoryRelayMessageUnion.options.map((option) => option.shape.type.value) as FactoryRelayMessageType[];

/** Which computer role receives each type. The deliver route refuses the rest with `message_type_not_allowed`. */
export const FACTORY_RUNNER_INBOUND_TYPES = [
  "stage.dispatch", "stage.message", "stage.cancel", "respond.dispatch", "employee.status.request",
] as const satisfies readonly FactoryRelayMessageType[];
export const FACTORY_COORDINATOR_INBOUND_TYPES = [
  "stage.event", "employee.status", "linear.event", "slack.event", "github.event",
] as const satisfies readonly FactoryRelayMessageType[];
/** Types an employee (factory) computer may send through the relay; provider events come only from the platform. */
export const FACTORY_EMPLOYEE_OUTBOUND_TYPES = ["stage.event", "employee.status"] as const satisfies readonly FactoryRelayMessageType[];

export type FactoryComputerRole = "coordinator" | "runner";

export function factoryMessageAllowedFor(role: FactoryComputerRole, type: string): type is FactoryRelayMessageType {
  const allowed: readonly string[] = role === "coordinator" ? FACTORY_COORDINATOR_INBOUND_TYPES : FACTORY_RUNNER_INBOUND_TYPES;
  return allowed.includes(type);
}

export type FactoryRelayParseResult =
  | { ok: true; message: FactoryRelayMessage }
  | { ok: false; code: "payload_too_large" | "invalid_request" };

/** Parse an untrusted relay body (string or parsed JSON) with the size check first. */
export function parseFactoryRelayMessage(input: string | unknown): FactoryRelayParseResult {
  let value: unknown = input;
  if (typeof input === "string") {
    if (utf8Bytes(input) > FACTORY_LIMITS.relayBodyBytes) return { ok: false, code: "payload_too_large" };
    try {
      value = JSON.parse(input);
    } catch (error) {
      if (error instanceof SyntaxError) return { ok: false, code: "invalid_request" };
      throw error;
    }
  }
  const parsed = FactoryRelayMessageSchema.safeParse(value);
  if (parsed.success) return { ok: true, message: parsed.data as FactoryRelayMessage };
  const tooLarge = parsed.error.issues.some((issue) => issue.message === "Relay message is over 64 KiB");
  return { ok: false, code: tooLarge ? "payload_too_large" : "invalid_request" };
}
