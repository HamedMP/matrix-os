import { z } from "zod/v4";

/**
 * Activity inbox contract (spec 2782 INB-1..12). Every source upserts items by
 * `(source, sourceRef)`; the gateway owns state, revision and read marks.
 */

/** Sources are an open, registered set (2780 interfaces.md); names are short snake_case. */
export const InboxSourceIdSchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
export type InboxSourceId = z.infer<typeof InboxSourceIdSchema>;
export const BUILTIN_INBOX_SOURCES = ["terminal", "coding_agent", "approval", "watchdog", "race", "chat", "rabbit", "computer"] as const;

export const CORE_INBOX_KINDS = ["approval", "question", "decision", "failed", "stalled", "deadlock", "done", "info"] as const;
export const CoreInboxKindSchema = z.enum(CORE_INBOX_KINDS);
export type CoreInboxKind = z.infer<typeof CoreInboxKindSchema>;
/** Other workstreams namespace their kinds by source (`store.review`, `discovery.capture_request`). */
export const NamespacedInboxKindSchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}\.[a-z][a-z0-9_]{0,47}$/);
export const InboxKindSchema = z.union([CoreInboxKindSchema, NamespacedInboxKindSchema]);
export type InboxKind = z.infer<typeof InboxKindSchema>;

export const InboxItemStateSchema = z.enum(["open", "resolved", "dismissed", "expired", "snoozed"]);
export type InboxItemState = z.infer<typeof InboxItemStateSchema>;

/** The row pill (34.4). Derived from kind; never sent by a source. */
export type InboxPill = "needs_you" | "failed" | "stalled" | "done" | "info";
export const MAYBE_INPUT_KIND = "agents.maybe_input";
const NEEDS_YOU_KINDS: ReadonlySet<string> = new Set(["approval", "question", "decision", "deadlock"]);
export function inboxPill(kind: InboxKind): InboxPill {
  if (kind === MAYBE_INPUT_KIND) return "info";
  if (NEEDS_YOU_KINDS.has(kind)) return "needs_you";
  if (kind === "failed") return "failed";
  if (kind === "stalled") return "stalled";
  if (kind === "done") return "done";
  // Namespaced kinds from other sources ask for the person unless they say otherwise.
  return kind.includes(".") ? "needs_you" : "info";
}
export function isNeedsYou(kind: InboxKind): boolean {
  return inboxPill(kind) === "needs_you" || inboxPill(kind) === "stalled";
}

/** Fixed action vocabulary: actions come from the source type, never from agent text. */
export const InboxActionTypeSchema = z.enum([
  "open", "dismiss", "snooze", "reply", "approve", "deny", "ask_why", "nudge", "interrupt", "retry", "not_blocked",
]);
export type InboxActionType = z.infer<typeof InboxActionTypeSchema>;
export const InboxActionSchema = z.object({
  type: InboxActionTypeSchema,
  label: z.string().min(1).max(40),
}).strict();
export type InboxAction = z.infer<typeof InboxActionSchema>;

/** Where "Open" jumps. Never a URL: renderers resolve each kind themselves. */
export const InboxTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("terminal"), workspaceId: z.string().min(1).max(128), tabId: z.string().min(1).max(128) }).strict(),
  z.object({ kind: z.literal("coding_thread"), threadId: z.string().min(1).max(160) }).strict(),
  z.object({ kind: z.literal("chat"), chatId: z.string().min(1).max(160) }).strict(),
  z.object({ kind: z.literal("node"), nodeId: z.string().min(1).max(400) }).strict(),
  /** A structured approval: Approve/Deny decide it; Open jumps to its pane. */
  z.object({ kind: z.literal("approval"), approvalId: z.string().uuid(), workspaceId: z.string().min(1).max(128), tabId: z.string().min(1).max(128) }).strict(),
  z.object({ kind: z.literal("race"), raceId: z.string().uuid() }).strict(),
  /** ORC-3 decision gate: the card loads the question and options and picks one. */
  z.object({ kind: z.literal("decision"), decisionId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal("rabbit"), rabbitId: z.string().min(1).max(128) }).strict(),
  z.object({ kind: z.literal("computer"), computerId: z.string().min(1).max(128) }).strict(),
  z.object({ kind: z.literal("none") }).strict(),
]);
export type InboxTarget = z.infer<typeof InboxTargetSchema>;

/** A selected owner's watchdog inspector. Terminal text is bounded and returned only on this read. */
export const WATCHDOG_STALL_MINUTES = 10;
/** Opt-in keeps the inbox readable by gateways and renderers with the previous strict schemas. */
export const INBOX_REPING_ACCEPT = "application/json; matrix-inbox-reping=1";
export const INBOX_REPING_STREAM_QUERY = "includeNextRepingAt";
/** One informational Activity entry per owner and computer for the last rejected wait. */
export const PREVENTED_WAIT_SOURCE_REF = "wait:prevented";
/** New desktop clients can request the cwd without changing the strict legacy response shape. */
export const StallDetailQuerySchema = z.strictObject({ includeCwd: z.literal("1").optional() });
export const StallDetailSchema = z.object({
  lastProgressAt: z.string().datetime(),
  screenState: z.enum(["unchanged", "changed", "unknown"]),
  sampledAt: z.string().datetime().nullable(),
  snapshot: z.string().max(2048).nullable(),
  waits: z.number().int().nonnegative(),
  cwd: z.string().max(4096).optional(),
}).strict();
export type StallDetail = z.infer<typeof StallDetailSchema>;

export const INBOX_TITLE_MAX = 80;
export const INBOX_PREVIEW_MAX = 180;
export const INBOX_REPLY_MAX = 280;

export const ActivityInboxItemSchema = z.object({
  id: z.string().uuid(),
  source: InboxSourceIdSchema,
  sourceRef: z.string().min(1).max(160),
  kind: InboxKindSchema,
  state: InboxItemStateSchema,
  revision: z.number().int().min(1),
  title: z.string().min(1).max(INBOX_TITLE_MAX),
  preview: z.string().max(INBOX_PREVIEW_MAX).nullable(),
  /** `harness` for the `name · harness · computer` line; null when unknown. */
  harness: z.string().max(32).nullable(),
  computerId: z.string().max(128).nullable(),
  target: InboxTargetSchema,
  actions: z.array(InboxActionSchema).max(4),
  suggestedReplies: z.array(z.string().min(1).max(INBOX_REPLY_MAX)).max(3),
  readAt: z.string().nullable(),
  readDevice: z.string().max(64).nullable(),
  snoozedUntil: z.string().nullable(),
  /** Server deadline for an open, unacknowledged watchdog stall. */
  nextRepingAt: z.string().datetime().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** The stream seq of this row's latest change; "mark all read" sends it back. */
  seq: z.number().int().min(0),
}).strict();
export type ActivityInboxItem = z.infer<typeof ActivityInboxItemSchema>;

/** What a source hands the inbox. The gateway assigns id, state, revision and seq. */
export const InboxSourceUpsertSchema = z.object({
  source: InboxSourceIdSchema,
  sourceRef: z.string().min(1).max(160),
  kind: InboxKindSchema,
  title: z.string().min(1).max(INBOX_TITLE_MAX),
  preview: z.string().max(INBOX_PREVIEW_MAX).nullable().optional(),
  harness: z.string().max(32).nullable().optional(),
  computerId: z.string().max(128).nullable().optional(),
  target: InboxTargetSchema,
  actions: z.array(InboxActionSchema).max(4).optional(),
  suggestedReplies: z.array(z.string().min(1).max(INBOX_REPLY_MAX)).max(3).optional(),
}).strict();
export type InboxSourceUpsert = z.infer<typeof InboxSourceUpsertSchema>;

export const InboxFilterSchema = z.enum(["all", "agents", "rabbits", "computers"]);
export type InboxFilter = z.infer<typeof InboxFilterSchema>;
export const INBOX_PAGE_MAX = 100;
export const InboxCursorSchema = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);

export const InboxListQuerySchema = z.object({
  filter: InboxFilterSchema.default("all"),
  cursor: InboxCursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(INBOX_PAGE_MAX).default(50),
}).strict();
export type InboxListQuery = z.infer<typeof InboxListQuerySchema>;

export const InboxCountsSchema = z.object({
  /** Open items that ask for the person (approval, question, decision, deadlock, stalled). */
  needsYou: z.number().int().min(0),
  open: z.number().int().min(0),
  byFilter: z.object({
    all: z.number().int().min(0),
    agents: z.number().int().min(0),
    rabbits: z.number().int().min(0),
    computers: z.number().int().min(0),
  }).strict(),
  /** The stream position these counts were read at. */
  seq: z.number().int().min(0),
}).strict();
export type InboxCounts = z.infer<typeof InboxCountsSchema>;

export const InboxListResponseSchema = z.object({
  items: z.array(ActivityInboxItemSchema).max(INBOX_PAGE_MAX),
  nextCursor: InboxCursorSchema.nullable(),
  counts: InboxCountsSchema,
}).strict();
export type InboxListResponse = z.infer<typeof InboxListResponseSchema>;

export const ClientRequestIdSchema = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/);

/** Inbox actions are a discriminated union keyed by `type` (no generic payload). */
export const InboxActRequestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("not_blocked"), baseRevision: z.number().int().min(1) }).strict(),
  z.object({ type: z.literal("dismiss"), baseRevision: z.number().int().min(1) }).strict(),
  z.object({ type: z.literal("snooze"), baseRevision: z.number().int().min(1), hours: z.number().int().min(1).max(168).default(24) }).strict(),
  /** Undo a dismiss or snooze within its window: reopens the item. */
  z.object({ type: z.literal("reopen"), baseRevision: z.number().int().min(1) }).strict(),
  z.object({ type: z.literal("resolve"), baseRevision: z.number().int().min(1) }).strict(),
  /** Stalled items (LIV-2): ask the agent for its status, or interrupt it. Only for items that target a terminal. */
  z.object({ type: z.literal("nudge"), baseRevision: z.number().int().min(1) }).strict(),
  z.object({ type: z.literal("interrupt"), baseRevision: z.number().int().min(1) }).strict(),
]);
export type InboxActRequest = z.infer<typeof InboxActRequestSchema>;

export const InboxActResponseSchema = z.object({ item: ActivityInboxItemSchema }).strict();

export const InboxMarkReadRequestSchema = z.object({
  itemIds: z.array(z.string().uuid()).max(INBOX_PAGE_MAX).optional(),
  /** "Mark all read": every open item whose latest change is at or below this seq. */
  upToSeq: z.number().int().min(0).optional(),
  device: z.string().min(1).max(64),
}).strict().refine((value) => value.itemIds !== undefined || value.upToSeq !== undefined, { message: "itemIds or upToSeq" });
export type InboxMarkReadRequest = z.infer<typeof InboxMarkReadRequestSchema>;

/** Generic error codes; clients map these to copy and show a generic message otherwise. */
export const AGENTS_ERROR_CODES = [
  "not_found", "stale_revision", "stale_approval", "wait_cycle", "feature_disabled", "rate_limited",
  "unavailable", "forbidden", "payload_too_large", "invalid_request", "conflict", "too_deep",
] as const;
export const AgentsErrorCodeSchema = z.enum(AGENTS_ERROR_CODES);
export type AgentsErrorCode = z.infer<typeof AgentsErrorCodeSchema>;
export const AgentsErrorResponseSchema = z.object({ error: AgentsErrorCodeSchema }).strict();

/**
 * A producer of inbox items in a renderer or another workstream (2780 interfaces.md).
 * `list` pages its own items; `subscribe` calls back on any change and returns an unsubscribe.
 */
export interface InboxSource {
  source: InboxSourceId;
  list(cursor?: string): Promise<{ items: InboxSourceUpsert[]; nextCursor: string | null }>;
  subscribe(onChange: () => void): () => void;
}

/** Which filter tab a source belongs to (34.4). */
export function inboxFilterOf(source: InboxSourceId): Exclude<InboxFilter, "all"> {
  if (source === "rabbit") return "rabbits";
  if (source === "computer") return "computers";
  return "agents";
}
