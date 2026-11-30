/**
 * Coordinator routes on the main gateway (`/api/factory/*`) and the deliver
 * route every gateway mounts (spec 2730 "Auth matrix"). Owner routes edit
 * factories, roles and employees; member routes read and steer runs. Params,
 * queries and bodies are validated with these schemas at the route boundary.
 */
import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "../primitives.js";
import { FactoryErrorCodeSchema } from "./codes.js";
import { FACTORY_FILE_LIMITS } from "./files.js";
import { EmployeeTitleSchema } from "./identity.js";
import {
  EmployeeIdSchema, FactoryClientKeySchema, FactorySlugSchema, LinearIdentifierSchema, MessageIdSchema, QuestionIdSchema,
  RoleIdSchema, RunIdSchema, StageRunIdSchema, ThreadIdSchema,
} from "./ids.js";
import {
  AccessSourceSchema, FACTORY_LIMITS, FactoryCommandNameSchema, FactoryEmployeeSchema, FactoryIssueSchema, FactoryMetricsSchema,
  FactoryQuestionSchema, FactoryRunEventSchema, FactoryRunSchema, FactoryStageRunSchema, FactoryThreadMessageSchema,
  FactoryThreadSchema, FileVersionSummarySchema, IsoTimestampSchema, RunStatusSchema, boundedText,
} from "./records.js";

export const FACTORY_API_BASE = "/api/factory";
export const FACTORY_DELIVER_PATH = "/api/internal/factory/deliver";
export const FACTORY_EVENTS_PATH = "/api/factory/events";
export const FACTORY_LINKED_ACCOUNTS_PATH = "/api/factory/linked-accounts";

/** The employee's avatar image (owner and members), cache-busted by its etag. */
export function factoryEmployeeAvatarPath(employeeId: string, etag?: string | null): string {
  const path = `${FACTORY_API_BASE}/employees/${encodeURIComponent(employeeId)}/avatar`;
  return etag ? `${path}?v=${encodeURIComponent(etag)}` : path;
}

export function factoryLinkedAccountPath(userId: string, provider: "github" | "linear"): string {
  return `${FACTORY_LINKED_ACCOUNTS_PATH}/${encodeURIComponent(userId)}/${provider}`;
}

const CursorSchema = z.string().regex(/^[A-Za-z0-9_=-]{1,200}$/);
const LimitSchema = z.coerce.number().int().min(1).max(200).default(50);

// ---------------------------------------------------------------------------
// Params.

export const FactoryParamsSchema = z.strictObject({ factoryId: FactorySlugSchema });
export const RoleParamsSchema = z.strictObject({ roleId: RoleIdSchema });
export const EmployeeParamsSchema = z.strictObject({ employeeId: EmployeeIdSchema });
export const RunParamsSchema = z.strictObject({ runId: RunIdSchema });
export const ThreadParamsSchema = z.strictObject({ threadId: ThreadIdSchema });
export const QuestionParamsSchema = z.strictObject({ questionId: QuestionIdSchema });
export const FileKindSchema = z.enum(["factory", "role"]);
export type FactoryFileKind = z.infer<typeof FileKindSchema>;

// ---------------------------------------------------------------------------
// Factories and roles (owner). Same shapes for both file kinds.

export const FactoryFileSummarySchema = z.strictObject({
  kind: FileKindSchema,
  id: FactorySlugSchema,
  name: z.string().max(80),
  /** Newest valid version, or null when no valid version exists yet. */
  version: z.number().int().min(1).nullable(),
  /** False when the file on disk is newer and invalid; the last valid version keeps serving. */
  valid: z.boolean(),
  issues: z.array(FactoryIssueSchema).max(50),
  /** `shipped` for a built-in role with no owner override. */
  origin: z.enum(["owner", "shipped"]),
  updatedAt: IsoTimestampSchema.nullable(),
});
export type FactoryFileSummary = z.infer<typeof FactoryFileSummarySchema>;

export const ListFactoryFilesResponseSchema = z.strictObject({ files: z.array(FactoryFileSummarySchema).max(500) });

export const FactoryFileDetailSchema = z.strictObject({
  summary: FactoryFileSummarySchema,
  /** Content of the served version (last valid). */
  content: z.string().max(FACTORY_FILE_LIMITS.factoryBytes),
  /** Content on disk when it differs and is invalid. */
  invalidContent: z.string().max(FACTORY_FILE_LIMITS.factoryBytes).nullable(),
});
export type FactoryFileDetail = z.infer<typeof FactoryFileDetailSchema>;

export const VersionQuerySchema = z.strictObject({ version: z.coerce.number().int().min(1).optional() });
export const ListVersionsResponseSchema = z.strictObject({ versions: z.array(FileVersionSummarySchema).max(1000) });

export const DiffQuerySchema = z.strictObject({ a: z.coerce.number().int().min(1), b: z.coerce.number().int().min(1) });
export const DiffResponseSchema = z.strictObject({ a: z.number().int(), b: z.number().int(), diff: z.string().max(256 * 1024) });

export const SaveFactoryFileBodySchema = z.strictObject({
  content: z.string().min(1).max(FACTORY_FILE_LIMITS.factoryBytes),
  message: z.string().trim().min(1).max(FACTORY_FILE_LIMITS.versionMessage),
  /** Optimistic concurrency: the version the editor started from (null for a new file). */
  baseVersion: z.number().int().min(1).nullable(),
});
export const RestoreFactoryFileBodySchema = z.strictObject({
  version: z.number().int().min(1),
  message: z.string().trim().min(1).max(FACTORY_FILE_LIMITS.versionMessage).optional(),
  /** Optimistic concurrency: the latest version the owner saw; a newer save answers 409. */
  baseVersion: z.number().int().min(1).optional(),
});
export const SaveFactoryFileResponseSchema = z.strictObject({
  version: z.number().int().min(1),
  summary: FactoryFileSummarySchema,
});

// ---------------------------------------------------------------------------
// Employees (owner, except listing which members may read).

export const ListEmployeesResponseSchema = z.strictObject({ employees: z.array(FactoryEmployeeSchema).max(200) });

/** Register a hire after the platform provisioned its computer, or a local employee in local test mode. */
export const HireEmployeeBodySchema = z.strictObject({
  clientRequestId: FactoryClientKeySchema,
  name: z.string().trim().min(1).max(60),
  /** Optional job title shown on the employee's profile and in its Linear signature. */
  title: EmployeeTitleSchema.optional(),
  /** The provisioned factory computer's slot; omitted for a local employee. */
  runtimeSlot: MatrixComputerRuntimeSlotSchema.optional(),
  local: z.boolean().default(false),
  accessSource: AccessSourceSchema,
  roles: z.array(z.strictObject({ roleId: RoleIdSchema, roleVersion: z.number().int().min(1).optional() })).min(1).max(16),
});
export const EmployeeResponseSchema = z.strictObject({ employee: FactoryEmployeeSchema });

export const PinEmployeeRoleBodySchema = z.strictObject({
  roleId: RoleIdSchema,
  roleVersion: z.number().int().min(1),
  baseRevision: z.number().int().min(1),
});
export const RetireEmployeeBodySchema = z.strictObject({ baseRevision: z.number().int().min(1) });

// ---------------------------------------------------------------------------
// Runs, threads, messages, commands, questions (owner or project member).

export const ListRunsQuerySchema = z.strictObject({
  factoryId: FactorySlugSchema.optional(),
  status: RunStatusSchema.optional(),
  active: z.enum(["true", "false"]).optional(),
  cursor: CursorSchema.optional(),
  limit: LimitSchema,
});
export const ListRunsResponseSchema = z.strictObject({ runs: z.array(FactoryRunSchema).max(200), nextCursor: CursorSchema.nullable() });

export const RunDetailResponseSchema = z.strictObject({
  run: FactoryRunSchema,
  stages: z.array(FactoryStageRunSchema).max(200),
  events: z.array(FactoryRunEventSchema).max(FACTORY_LIMITS.eventsPerRun),
  thread: FactoryThreadSchema.nullable(),
  questions: z.array(FactoryQuestionSchema).max(100),
  roleVersions: z.array(z.strictObject({ roleId: RoleIdSchema, version: z.number().int().min(1) })).max(16),
});

export const ListMessagesQuerySchema = z.strictObject({
  afterSeq: z.coerce.number().int().min(0).optional(),
  limit: LimitSchema,
});
export const ListMessagesResponseSchema = z.strictObject({
  messages: z.array(FactoryThreadMessageSchema).max(200),
  nextAfterSeq: z.number().int().min(0).nullable(),
});

/** Post to a run thread, an employee thread, or a thread by id. Slash commands in the body act for members. */
export const PostFactoryMessageBodySchema = z.strictObject({
  clientMessageId: FactoryClientKeySchema,
  body: boundedText(FACTORY_LIMITS.messageBytes, 1),
  /** Reply to an open question, when the UI posts from a question card. */
  questionId: QuestionIdSchema.optional(),
});
export const PostFactoryMessageResponseSchema = z.strictObject({
  message: FactoryThreadMessageSchema,
  /** True when an identical clientMessageId was already stored. */
  duplicate: z.boolean(),
});

export const RunCommandBodySchema = z.strictObject({
  clientRequestId: FactoryClientKeySchema,
  command: FactoryCommandNameSchema,
  note: z.string().max(500).optional(),
});
export const RunCommandResponseSchema = z.strictObject({ run: FactoryRunSchema, reply: z.string().max(2000).nullable() });

export const AnswerQuestionBodySchema = z.strictObject({
  clientRequestId: FactoryClientKeySchema,
  answer: z.string().trim().min(1).max(4096),
});
export const AnswerQuestionResponseSchema = z.strictObject({ question: FactoryQuestionSchema });

/** Control Tower "New task": a card on the factory's board, optionally linked to a Linear issue. */
export const CreateFactoryTaskBodySchema = z.strictObject({
  clientRequestId: FactoryClientKeySchema,
  factoryId: FactorySlugSchema,
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(50_000).optional(),
  linearIdentifier: LinearIdentifierSchema.optional(),
}).refine((body) => body.title || body.linearIdentifier, "Give a title or a Linear issue");
export const CreateFactoryTaskResponseSchema = z.strictObject({ taskId: z.string().regex(/^task_[A-Za-z0-9_-]{1,128}$/) });

export const MetricsQuerySchema = z.strictObject({
  factoryId: FactorySlugSchema.optional(),
  windowDays: z.coerce.number().int().min(1).max(90).default(7),
});
export const MetricsResponseSchema = z.strictObject({ metrics: FactoryMetricsSchema });

/** What the coordinator reports about its own setup, so Control Tower can show setup notices. */
export const FactoryStatusResponseSchema = z.strictObject({
  available: z.boolean(),
  code: FactoryErrorCodeSchema.nullable(),
  role: z.enum(["owner", "member"]),
  localMode: z.boolean(),
  integrations: z.strictObject({ github: z.boolean(), linear: z.boolean(), slack: z.boolean() }),
  /** Owner only, in local test mode: what local employees still need. Null for members and outside local mode. */
  localSetup: z.strictObject({ githubToken: z.boolean() }).nullable().default(null),
});

/**
 * A development GitHub token for local test mode: a fine-grained token
 * (`github_pat_…`) or a classic one (`ghp_…`). Never returned by any route.
 */
export const FactoryDevGithubTokenSchema = z.string().trim().max(255)
  .regex(/^(?:github_pat_[A-Za-z0-9_]{40,240}|ghp_[A-Za-z0-9]{36})$/);
/** `POST /api/factory/setup/dev-github-token` (owner, local test mode only). */
export const SaveDevGithubTokenBodySchema = z.strictObject({ token: FactoryDevGithubTokenSchema });
export const SaveDevGithubTokenResponseSchema = z.strictObject({ saved: z.literal(true) });
export const FACTORY_DEV_GITHUB_TOKEN_PATH = "/api/factory/setup/dev-github-token";

// ---------------------------------------------------------------------------
// Live events (`/api/factory/events`, SSE or WS). Signals only; clients refetch.

export const FactoryLiveEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("run.updated"), runId: RunIdSchema, revision: z.number().int().min(1), at: IsoTimestampSchema }),
  z.strictObject({ type: z.literal("stage.updated"), runId: RunIdSchema.nullable(), stageRunId: StageRunIdSchema, at: IsoTimestampSchema }),
  z.strictObject({ type: z.literal("message.created"), threadId: ThreadIdSchema, messageId: MessageIdSchema, seq: z.number().int().min(1), at: IsoTimestampSchema }),
  z.strictObject({ type: z.literal("question.updated"), runId: RunIdSchema, questionId: QuestionIdSchema, at: IsoTimestampSchema }),
  z.strictObject({ type: z.literal("employee.updated"), employeeId: EmployeeIdSchema, revision: z.number().int().min(1), at: IsoTimestampSchema }),
  z.strictObject({ type: z.literal("files.updated"), kind: FileKindSchema, id: FactorySlugSchema, version: z.number().int().min(1).nullable(), at: IsoTimestampSchema }),
]);
export type FactoryLiveEvent = z.infer<typeof FactoryLiveEventSchema>;

// ---------------------------------------------------------------------------
// Deliver (`POST /api/internal/factory/deliver`): body is a FactoryRelayMessage, envelope in the header.

export const FactoryDeliverResponseSchema = z.union([
  z.strictObject({ ok: z.literal(true), result: z.unknown().optional() }),
  z.strictObject({ error: z.strictObject({ code: FactoryErrorCodeSchema }) }),
]);
export type FactoryDeliverResponse = z.infer<typeof FactoryDeliverResponseSchema>;
