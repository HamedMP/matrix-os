import { z } from "zod";
import { AttachmentId, attachmentLimits, FolderPath, ImageAttachment } from "./chat-tools.ts";
import { AccountId, ComputerId, ProjectId, SessionId } from "./ids.ts";

export * from "./chat-tools.ts";

const id = <T extends string>(prefix: T) =>
  z
    .string()
    .regex(new RegExp(`^${prefix}_[a-z0-9-]{1,64}$`))
    .brand<T>();
export const TurnId = id("trn");
export const ItemId = id("itm");
export const RequestId = id("req");
export type TurnId = z.infer<typeof TurnId>;
export type ItemId = z.infer<typeof ItemId>;
export type RequestId = z.infer<typeof RequestId>;

export const HarnessKind = z.enum([
  "claude-code",
  "codex",
  "opencode",
  "pi",
  "antigravity",
  "hermes",
  "cursor",
  "kiro",
  "muse",
  "acp",
  "fx",
]);
export type HarnessKind = z.infer<typeof HarnessKind>;
export const Effort = z.enum(["low", "medium", "high", "max"]);
export type Effort = z.infer<typeof Effort>;
const ModelId = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]*$/);
export const Model = z.object({ id: ModelId, name: z.string().min(1).max(120), efforts: Effort.array() });
export type Model = z.infer<typeof Model>;
export const Selection = z.object({
  harness: HarnessKind,
  accountId: AccountId,
  model: ModelId,
  effort: Effort.nullable(),
});
export type Selection = z.infer<typeof Selection>;
export const HarnessCapabilities = z.object({
  streamsText: z.boolean(),
  streamsReasoning: z.boolean(),
  interrupt: z.boolean(),
  resume: z.boolean(),
  queue: z.boolean(),
  steer: z.boolean(),
  approvals: z.object({ commands: z.boolean(), fileChanges: z.boolean() }),
  rollbackConversation: z.boolean(),
  modelSwitchInSession: z.boolean(),
  efforts: Effort.array(),
});
export type HarnessCapabilities = z.infer<typeof HarnessCapabilities>;
export const HarnessStatus = z.object({
  harness: HarnessKind,
  computerId: ComputerId,
  state: z.enum(["missing", "signed-out", "ready", "broken"]),
  remedy: z.string().max(200).optional(),
  binary: z.string().nullable(),
  version: z.string().max(120).nullable(),
  capabilities: HarnessCapabilities,
  models: Model.array(),
});
export type HarnessStatus = z.infer<typeof HarnessStatus>;
const queued = {
  clientRequestId: z.uuid(),
  text: z.string().max(128000),
  selection: Selection,
  attachments: AttachmentId.array().max(attachmentLimits.imagesPerMessage),
};
export const HostQueue = z.object({
  revision: z.int().nonnegative(),
  paused: z.string().max(100).nullable(),
  items: z
    .object({ ...queued, images: ImageAttachment.array().max(attachmentLimits.imagesPerMessage) })
    .array()
    .max(12),
});
export type HostQueue = z.infer<typeof HostQueue>;
const change = { sessionId: SessionId, revision: z.int().nonnegative() };
export const FollowUpRequest = z.discriminatedUnion("action", [
  z
    .strictObject({ action: z.literal("add"), sessionId: SessionId, ...queued })
    .refine((v) => v.text.trim() || v.attachments.length),
  z.strictObject({ action: z.literal("pause"), ...change }),
  z.strictObject({ action: z.literal("resume"), ...change }),
  z.strictObject({ action: z.literal("edit"), ...change, id: z.uuid(), text: z.string().max(128000) }),
  z.strictObject({ action: z.literal("remove"), ...change, id: z.uuid(), confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal("up"), ...change, id: z.uuid() }),
  z.strictObject({
    action: z.literal("steer"),
    sessionId: SessionId,
    turnId: TurnId,
    text: z.string().trim().min(1).max(128000),
  }),
]);
export type FollowUpRequest = z.infer<typeof FollowUpRequest>;
export const FollowUpReply = z.object({ ok: z.literal(true) });
export const ChatSession = z.object({
  id: SessionId,
  kind: z.literal("chat"),
  queue: HostQueue.optional(),
  computerId: ComputerId,
  projectId: ProjectId.nullable(),
  title: z.string().min(1).max(120),
  harness: HarnessKind,
  accountId: AccountId,
  branch: z.string().max(120).nullable(),
  status: z.enum(["working", "needs-you", "done", "failed", "idle"]),
  updatedAt: z.iso.datetime(),
  cwd: FolderPath.nullable().default(null),
  parentId: SessionId.nullable().default(null),
});
export type ChatSession = z.infer<typeof ChatSession>;
export const TurnStatus = z.enum(["queued", "starting", "running", "waiting", "completed", "interrupted", "failed"]);
export type TurnStatus = z.infer<typeof TurnStatus>;
export const Failure = z.object({
  class: z.enum(["usage_limit", "harness_error", "transport", "permission", "unknown"]),
  message: z.string().min(1).max(4096),
  resetAt: z.iso.datetime().nullable(),
  retryable: z.boolean(),
});
export type Failure = z.infer<typeof Failure>;
const count = z.int().nonnegative();
export const TurnTokenUsage = z.object({
  usageStatus: z.enum(["complete", "partial", "unavailable"]),
  usageScope: z.literal("main_agent"),
  hasSubagents: z.boolean(),
  inputTokens: count.optional(),
  outputTokens: count.optional(),
  reasoningTokens: count.optional(),
  cachedInputTokens: count.optional(),
  cacheCreationTokens: count.optional(),
  models: ModelId.array().optional(),
  localCommand: z.boolean().optional(),
  otherUsage: z.object({ inputTokens: count, outputTokens: count }).optional(),
});
export type TurnTokenUsage = z.infer<typeof TurnTokenUsage>;
const hash = z.string().regex(/^[a-f0-9]{40,64}$/);
export const Checkpoint = z.object({
  before: hash,
  after: hash,
  guard: hash,
  paths: z.string().max(4096).array().min(1).max(200),
  restored: z.boolean(),
});
export type Checkpoint = z.infer<typeof Checkpoint>;
export const Turn = z.object({
  checkpoint: Checkpoint.optional(),
  id: TurnId,
  sessionId: SessionId,
  selection: Selection,
  status: TurnStatus,
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  failure: Failure.nullable(),
  usage: TurnTokenUsage.nullable(),
});
export type Turn = z.infer<typeof Turn>;

const base = { id: ItemId, turnId: TurnId, sessionId: SessionId };
export const Approval = z.object({
  ...base,
  type: z.literal("approval"),
  requestId: RequestId,
  command: z.string().min(1).max(131072),
  state: z.enum(["pending", "approved", "denied", "cancelled"]),
});
export type Approval = z.infer<typeof Approval>;
export const ToolCall = z.object({
  ...base,
  type: z.literal("tool_call"),
  name: z.string().max(256),
  title: z.string().max(512),
  status: z.enum(["running", "completed", "failed", "cancelled"]),
  inputPreview: z.string().max(4096),
  outputBytes: count,
});
export type ToolCall = z.infer<typeof ToolCall>;
export const Item = z.discriminatedUnion("type", [
  z.object({
    ...base,
    type: z.literal("user_message"),
    text: z.string().max(128_000),
    attachments: ImageAttachment.array().max(attachmentLimits.imagesPerMessage).default([]),
  }),
  z.object({ ...base, type: z.literal("assistant_message"), text: z.string() }),
  z.object({ ...base, type: z.literal("reasoning"), text: z.string() }),
  ToolCall,
  Approval,
  z.object({ ...base, type: z.literal("error"), failure: Failure }),
  z.object({
    ...base,
    type: z.literal("notice"),
    title: z.string().min(1).max(200),
    message: z.string().max(1000),
    server: z.string().max(120).nullable(),
  }),
]);
export type Item = z.infer<typeof Item>;
export const ChatEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.updated"), session: ChatSession }),
  z.object({ type: z.literal("turn.updated"), turn: Turn }),
  z.object({ type: z.literal("item.updated"), item: Item }),
]);
export type ChatEvent = z.infer<typeof ChatEvent>;
export const StreamItem = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snapshot"),
    seq: count,
    session: ChatSession,
    turns: Turn.array(),
    items: Item.array(),
    hasOlder: z.boolean(),
  }),
  z.object({ kind: z.literal("event"), seq: count, event: ChatEvent }),
  z.object({ kind: z.literal("text-delta"), seq: count, itemId: ItemId, offset: count, chunk: z.string().min(1) }),
  z.object({ kind: z.literal("synced") }),
]);
export type StreamItem = z.infer<typeof StreamItem>;

const receipt = { clientRequestId: z.string().trim().min(1).max(128).optional() };
const target = { sessionId: SessionId, ...receipt };
const message = {
  text: z.string().max(128_000),
  attachments: AttachmentId.array().max(attachmentLimits.imagesPerMessage).default([]),
};
const hasContent = (input: { readonly text: string; readonly attachments: readonly unknown[] }) =>
  input.text.trim().length > 0 || input.attachments.length > 0;
export const StartChat = z
  .strictObject({
    ...receipt,
    ...message,
    computerId: ComputerId,
    projectId: ProjectId.nullable().default(null),
    selection: Selection,
    cwd: FolderPath.nullable().default(null),
    forkFrom: SessionId.nullable().default(null),
  })
  .refine(hasContent);
export const SendMessage = z
  .strictObject({
    ...target,
    ...message,
    selection: Selection.optional(),
    intent: z.literal("turn").default("turn"),
  })
  .refine(hasContent);
export const StopTurn = z.strictObject({ ...target, turnId: TurnId });
export const RetryTurn = StopTurn.extend({ selection: Selection.optional() });
export const AnswerRequest = z.strictObject({ ...target, requestId: RequestId, decision: z.enum(["approve", "deny"]) });
export const SubscribeChat = z.strictObject({ sessionId: SessionId, afterSeq: count.nullish() });
export const ListSessions = z.strictObject({ computerId: ComputerId });
export const ChatCommand = z.discriminatedUnion("method", [
  z.object({ method: z.literal("startChat"), params: StartChat }),
  z.object({ method: z.literal("sendMessage"), params: SendMessage }),
  z.object({ method: z.literal("stopTurn"), params: StopTurn }),
  z.object({ method: z.literal("retryTurn"), params: RetryTurn }),
  z.object({ method: z.literal("answerRequest"), params: AnswerRequest }),
]);
export type ChatCommand = z.infer<typeof ChatCommand>;
export * from "./chat-workspace.ts";
