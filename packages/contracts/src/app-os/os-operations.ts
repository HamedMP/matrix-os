import { z } from "zod/v4";
import { SAFE_SLUG } from "#contract-primitives";

/**
 * Schemas of the App OS operations for apps, chats, agents, notifications and
 * usage (spec 2797 → Data layer → Operations to add). Rows are flat: every
 * field is a scalar, so a view can bind them without reaching into nested
 * values, and each row schema matches the `shape` its operation declares.
 * Outputs keep only their own fields, so parsing a native reply projects it.
 */

const Text = (max: number) => z.string().max(max);
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}(?:T[0-9:.]+(?:Z|[+-]\d{2}:\d{2}))?$/);
const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const ChatId = z.string().regex(/^chat_[A-Za-z0-9_-]{1,160}$/);
const RunId = z.string().regex(/^run_[A-Za-z0-9_-]{1,160}$/);
const RequestId = z.string().regex(/^req_[A-Za-z0-9_-]{1,120}$/);
const ApprovalId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const SessionId = z.string().regex(/^sess_[A-Za-z0-9_-]{1,128}$/);
const AppSlug = z.string().regex(SAFE_SLUG);
const Limit = z.int().min(1).max(100);
export const APP_OS_ROW_LIMIT = 500;

// ── Apps ────────────────────────────────────────────────────────────────
export const AppOsAppRowSchema = z.object({
  slug: AppSlug,
  name: Text(120),
  description: Text(500),
  category: Text(60),
});

// ── Chats ───────────────────────────────────────────────────────────────
export const AppOsChatRowSchema = z.object({
  id: ChatId,
  title: Text(200),
  preview: Text(280),
  lifecycle: z.enum(["active", "archived"]),
  attention: z.enum(["none", "approval_required", "input_required", "failed"]),
  status: z.enum(["idle", "accepted", "running", "waiting_for_approval", "waiting_for_input"]),
  messageCount: Count,
  updatedAt: IsoDate,
});

export const AppOsChatMessageSchema = z.object({
  id: z.string().min(1).max(160),
  chatId: ChatId,
  role: z.enum(["user", "assistant", "tool", "system"]),
  text: Text(8_000),
  at: IsoDate,
});
export const AppOsChatStreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), messages: z.array(AppOsChatMessageSchema).max(100) }),
  z.object({ type: z.literal("message"), message: AppOsChatMessageSchema }),
]);

// ── Agents ──────────────────────────────────────────────────────────────
export const APP_OS_AGENT_NAMES = ["claude", "codex", "opencode", "pi"] as const;
const AgentName = z.enum(APP_OS_AGENT_NAMES);
export const AppOsAgentRowSchema = z.object({
  id: SessionId,
  agent: z.union([AgentName, z.literal("shell")]),
  status: z.enum(["starting", "running", "idle", "waiting", "exited", "failed", "degraded"]),
  project: Text(80),
  startedAt: IsoDate,
  lastActivityAt: IsoDate,
});
/** A tab running an agent: names and status only, no working folder or message text. */
const AgentTabSchema = z.object({
  id: z.string().min(1).max(200),
  name: Text(200),
  state: z.enum(["live", "finished"]),
  status: z.enum(["idle", "working", "done", "blocked", "error", "unknown"]),
});
export const AppOsAgentEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), agents: z.array(AgentTabSchema).max(1_024) }),
  z.object({ type: z.literal("changed"), agent: AgentTabSchema }),
  z.object({ type: z.literal("removed"), id: z.string().min(1).max(200) }),
]);

// ── Notifications ───────────────────────────────────────────────────────
export const AppOsNoticeSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["approval", "question", "reply_finished", "run_failed"]),
  source: z.enum(["canonical_chat", "bot", "coding_agent"]),
  title: Text(200),
  preview: Text(280),
  urgency: z.enum(["high", "normal"]),
  chatId: Text(200),
  at: IsoDate,
});
export const AppOsNoticeEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), notices: z.array(AppOsNoticeSchema).max(100) }),
  z.object({ type: z.literal("notice"), notice: AppOsNoticeSchema }),
]);

// ── Usage ───────────────────────────────────────────────────────────────
export const AppOsUsageRowSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.number().finite().min(0),
  kind: z.enum(["claude", "codex"]),
});

const Ok = z.object({ ok: z.literal(true) });

/** Entries for `APP_OS_OPERATIONS`; `shape` is the `DataShape` of the output or event. */
export const APP_OS_PART1_OPERATIONS = {
  "apps.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<{slug: string, name: string, description: string, category: string}>",
    input: z.strictObject({}),
    output: z.array(AppOsAppRowSchema).max(APP_OS_ROW_LIMIT),
  },
  /** The gateway checks the app exists; the host then opens its window or view. */
  "apps.open": {
    since: 1, kind: "call", target: "host", surfaces: "all", scope: null,
    shape: "{ok: boolean}",
    input: z.strictObject({ slug: AppSlug }),
    output: Ok,
  },
  "chats.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "chats.read",
    shape: "rows<{id: string, title: string, preview: string, lifecycle: string, attention: string, status: string, messageCount: number, updatedAt: date}>",
    input: z.strictObject({
      limit: Limit.optional(),
      lifecycle: z.enum(["active", "archived"]).optional(),
      unreadOnly: z.boolean().optional(),
    }),
    output: z.array(AppOsChatRowSchema).max(100),
  },
  "chats.stream": {
    since: 1, kind: "subscribe", target: "gateway", surfaces: "all", scope: "chats.read",
    shape: "stream<message>",
    input: z.strictObject({ chatId: ChatId, limit: Limit.optional() }),
    event: AppOsChatStreamEventSchema,
  },
  /** Sends into an existing Chat with that Chat's own model and modes; a view never picks them. */
  "chats.send": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "chats.send",
    shape: "{turnId: string}",
    input: z.strictObject({ chatId: ChatId, text: z.string().trim().min(1).max(8_000), requestId: RequestId.optional() }),
    output: z.object({ turnId: z.string().min(1).max(160) }),
  },
  "chats.approve": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "chats.approve",
    shape: "{ok: boolean}",
    input: z.strictObject({
      chatId: ChatId, runId: RunId, approvalId: ApprovalId,
      decision: z.enum(["approve", "approve_for_session", "decline"]),
      requestId: RequestId.optional(),
    }),
    output: Ok,
  },
  "agents.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<{id: string, agent: string, status: string, project: string, startedAt: date, lastActivityAt: date}>",
    input: z.strictObject({
      limit: Limit.optional(),
      status: AppOsAgentRowSchema.shape.status.optional(),
    }),
    output: z.array(AppOsAgentRowSchema).max(100),
  },
  "agents.events": {
    since: 1, kind: "subscribe", target: "gateway", surfaces: "all", scope: null,
    shape: "stream<agentEvent>",
    input: z.strictObject({}),
    event: AppOsAgentEventSchema,
  },
  "agents.start": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.run",
    shape: "{id: string}",
    input: z.strictObject({
      agent: AgentName,
      prompt: z.string().trim().min(1).max(8_000).optional(),
      projectSlug: AppSlug.optional(),
    }),
    output: z.object({ id: SessionId }),
  },
  "agents.stop": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.run",
    shape: "{ok: boolean}",
    input: z.strictObject({ id: SessionId }),
    output: Ok,
  },
  "notifications.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<{id: string, kind: string, source: string, title: string, preview: string, urgency: string, chatId: string, at: date}>",
    input: z.strictObject({ limit: Limit.optional() }),
    output: z.array(AppOsNoticeSchema).max(100),
  },
  "notifications.events": {
    since: 1, kind: "subscribe", target: "gateway", surfaces: "all", scope: null,
    shape: "stream<notice>",
    input: z.strictObject({}),
    event: AppOsNoticeEventSchema,
  },
  "usage.summary": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: null,
    shape: "rows<{date: date, amount: number, kind: string}>",
    input: z.strictObject({
      days: z.enum(["7", "30", "90", "365"]).optional(),
      metric: z.enum(["tokens", "requests", "usd"]).optional(),
    }),
    output: z.array(AppOsUsageRowSchema).max(APP_OS_ROW_LIMIT * 2),
  },
} as const;
