import { z } from "zod/v4";
import { BotInteractionPayloadSchema } from "#bots/interactions";
import { BotBlockedReasonSchema } from "#bots/tasks";

/** One meter: 0–100, or null when there is nothing to measure. A blocking meter shows at most 10. */
export const RabbitNeedMeterSchema = z.object({
  value: z.number().int().min(0).max(100).nullable(),
  blocking: z.boolean(),
  asOf: z.iso.datetime({ offset: true }),
  /** Why a meter has no value: Budget without a limit, or nothing recorded yet. */
  note: z.enum(["no_daily_limit", "not_measured", "nothing_connected"]).optional(),
}).strict();
export type RabbitNeedMeter = z.infer<typeof RabbitNeedMeterSchema>;

export const RABBIT_NEED_KINDS = ["information", "permissions", "budget", "access"] as const;
export type RabbitNeedKind = (typeof RABBIT_NEED_KINDS)[number];
export const RabbitNeedsSchema = z.object({
  information: RabbitNeedMeterSchema,
  permissions: RabbitNeedMeterSchema,
  budget: RabbitNeedMeterSchema,
  access: RabbitNeedMeterSchema,
}).strict();
export type RabbitNeeds = z.infer<typeof RabbitNeedsSchema>;

type BlockedReason = z.infer<typeof BotBlockedReasonSchema>;
/**
 * Every blocked reason maps to exactly one outcome (spec "Needs derivation").
 * `deadline_reached` fills no meter; it raises a Needs you item with `retry_task`.
 */
export const BLOCKED_REASON_NEED: Record<BlockedReason, RabbitNeedKind | "retry_task"> = {
  grant_revoked: "permissions",
  policy_denied: "permissions",
  budget_exhausted: "budget",
  funds_unavailable: "budget",
  root_unavailable: "access",
  tool_unavailable: "access",
  model_unavailable: "access",
  capacity_unavailable: "access",
  deadline_reached: "retry_task",
};

export interface RabbitNeedsInput {
  now: Date;
  /** Pending interactions only; expired and cancelled ones never count. */
  pendingQuestions: { blocking: number; nonBlocking: number };
  pendingApprovals: number;
  pendingAccountRequests: number;
  grantsExpiringWithin24h: number;
  blockedReasons: readonly BlockedReason[];
  /** Matrix-funded spend today; null when it was not recorded. */
  spentTodayMicroUsd: number | null;
  dailyBudgetMicroUsd: number | null;
  inventory: { usable: number; total: number };
  /** The home computer has been offline 5 s or more with queued work. */
  homeOfflineWithQueuedWork: boolean;
}

const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value)));
const meter = (value: number | null, blocking: boolean, asOf: string, note?: RabbitNeedMeter["note"]): RabbitNeedMeter =>
  ({ value: value === null ? null : blocking ? Math.min(clamp(value), 10) : clamp(value), blocking, asOf, ...(value === null && note ? { note } : {}) });

/** FR-14: pure needs derivation, computed on the server. */
export function deriveRabbitNeeds(input: RabbitNeedsInput): RabbitNeeds {
  const asOf = input.now.toISOString();
  const outcome = (kind: RabbitNeedKind) => input.blockedReasons.some((reason) => BLOCKED_REASON_NEED[reason] === kind);
  const information = 100 - 35 * input.pendingQuestions.blocking - 15 * input.pendingQuestions.nonBlocking;
  const permissions = 100 - 20 * input.grantsExpiringWithin24h;
  const budget = input.dailyBudgetMicroUsd === null || input.dailyBudgetMicroUsd === 0 || input.spentTodayMicroUsd === null
    ? null : 100 * (1 - input.spentTodayMicroUsd / input.dailyBudgetMicroUsd);
  const access = input.inventory.total === 0 ? null : (100 * input.inventory.usable) / input.inventory.total;
  return {
    information: meter(information, input.pendingQuestions.blocking > 0, asOf),
    permissions: meter(permissions, input.pendingApprovals > 0 || outcome("permissions"), asOf),
    budget: meter(budget, outcome("budget"), asOf, input.dailyBudgetMicroUsd === null || input.dailyBudgetMicroUsd === 0 ? "no_daily_limit" : "not_measured"),
    access: meter(access, outcome("access") || input.pendingAccountRequests > 0 || input.homeOfflineWithQueuedWork, asOf, "nothing_connected"),
  };
}

/** The card's single Needs bar: the minimum of the non-null meters (blocking first). */
export function rabbitNeedsBar(needs: RabbitNeeds): { kind: RabbitNeedKind; value: number; blocking: boolean } | null {
  // A blocking meter stays eligible even when its level is unmeasured (shown empty), so blocked work is never hidden.
  const meters = RABBIT_NEED_KINDS.flatMap((kind) => needs[kind].value === null && !needs[kind].blocking ? []
    : [{ kind, value: needs[kind].value ?? 0, blocking: needs[kind].blocking }]);
  if (meters.length === 0) return null;
  return meters.reduce((low, next) => (next.blocking && !low.blocking) || (next.blocking === low.blocking && next.value < low.value) ? next : low);
}

export function anyNeedBlocking(needs: RabbitNeeds): boolean {
  return RABBIT_NEED_KINDS.some((kind) => needs[kind].blocking);
}

/** FR-15 fix kinds: exactly one primary fix per Needs you item. */
export const RABBIT_FIX_KINDS = ["answer", "approve", "grant", "raise_budget", "connect", "start_computer", "retry_task"] as const;
export const RabbitNeedFixKindSchema = z.enum(RABBIT_FIX_KINDS);

/** The longest approval preview a one-click Approve may show inline; anything larger is reviewed in its chat. */
export const RABBIT_INLINE_APPROVAL_PREVIEW_MAX = 4096;

/**
 * Everything an approval authorizes, as the canonical bot approval stores it: the tool, the account it acts as, who
 * sees it and the whole preview. A one-click Approve is offered only with this in front of the owner (Codex r6 P0).
 */
export const RabbitApprovalReviewSchema = z.object({
  tool: z.string().min(1).max(128),
  account: z.object({ service: z.string().min(1).max(64), label: z.string().min(1).max(480) }).strict().nullable(),
  audience: z.string().min(1).max(160),
  preview: z.string().max(RABBIT_INLINE_APPROVAL_PREVIEW_MAX),
}).strict();
export type RabbitApprovalReview = z.infer<typeof RabbitApprovalReviewSchema>;

/** The inline review of a stored approval payload, or null when it must be reviewed in its chat (too large or unreadable). */
export function approvalReviewFrom(payload: unknown): RabbitApprovalReview | null {
  const parsed = BotInteractionPayloadSchema.safeParse(payload);
  if (!parsed.success || parsed.data.kind !== "approval") return null;
  const approval = parsed.data;
  if (approval.tool === "routine.activate" || approval.preview.length > RABBIT_INLINE_APPROVAL_PREVIEW_MAX) return null;
  const review = RabbitApprovalReviewSchema.safeParse({
    tool: approval.tool, account: approval.account ?? null, audience: approval.audience, preview: approval.preview,
  });
  return review.success ? review.data : null;
}

/**
 * Why an approval can only be granted once: the call maps to no rabbit action class (`unclassified`), one of its
 * classes is never granted in one click (`risky`), or the owner's or the organization's rules or this rabbit's own
 * "Never" forbid allowing it (`rules`).
 */
export const RABBIT_GRANT_ONCE_REASONS = ["unclassified", "risky", "rules"] as const;

/**
 * R.10 fix strip for an approval. "Grant once" approves the pending call. "Grant and continue" is offered only when
 * `persistent`: it first records a standing Allow for `actionClasses` on this rabbit alone, after which calls of
 * those classes stop asking. Derived on the server from the pending call, never from the client.
 */
export const RabbitNeedGrantSchema = z.object({
  persistent: z.boolean(),
  /** The classes "Grant and continue" allows; empty when it is not offered. */
  actionClasses: z.array(z.string().regex(/^[a-z_]{1,32}$/)).max(4),
  /** The grant line, from allowlisted words and the rabbit's name; never the call's arguments. */
  label: z.string().min(1).max(160),
  /** Present exactly when `persistent` is false. */
  onceOnly: z.enum(RABBIT_GRANT_ONCE_REASONS).optional(),
}).strict().refine((grant) => grant.persistent === (grant.onceOnly === undefined) && grant.persistent === (grant.actionClasses.length > 0),
  { message: "Invalid grant" });
export type RabbitNeedGrant = z.infer<typeof RabbitNeedGrantSchema>;

/** A Needs you item ID: the interaction or the blocked task it stands for. */
export const RabbitNeedItemIdSchema = z.string().regex(/^(in|task)_[A-Za-z0-9_-]{8,64}$/);

/** "Ask me later" hides an item from its owner for this long; what it stands for stays pending. */
export const RABBIT_NEED_SNOOZE_MS = 60 * 60 * 1000;
export const RabbitNeedSnoozeRequestSchema = z.object({}).strict();
export const RabbitNeedSnoozeResponseSchema = z.object({
  itemId: RabbitNeedItemIdSchema,
  snoozedUntil: z.iso.datetime({ offset: true }),
}).strict();

/** R.10 item: a title, a cause and one fix. IDs and allowlisted copy only. */
export const RabbitNeedsYouItemSchema = z.object({
  itemId: z.string().min(1).max(80),
  need: z.enum(RABBIT_NEED_KINDS).nullable(),
  title: z.string().min(1).max(120),
  cause: z.string().min(1).max(240),
  fix: z.object({
    kind: RabbitNeedFixKindSchema,
    chatId: z.string().min(1).max(160),
    /** Present for approve: the interaction and the revision to resolve against. */
    interactionId: z.string().regex(/^in_[A-Za-z0-9_-]{8,64}$/).optional(),
    baseRevision: z.number().int().min(1).optional(),
    /** For approve: the whole action when it fits inline. Absent, the owner reviews it in its chat (no one-click Approve). */
    review: RabbitApprovalReviewSchema.optional(),
    /** For approve with a `review`: what the fix strip grants. Absent on items from an older host bundle. */
    grant: RabbitNeedGrantSchema.optional(),
  }).strict(),
  since: z.iso.datetime({ offset: true }),
}).strict();
export type RabbitNeedsYouItem = z.infer<typeof RabbitNeedsYouItemSchema>;
export const RabbitNeedsYouResponseSchema = z.object({ items: z.array(RabbitNeedsYouItemSchema).max(20) }).strict();

const BLOCKED_COPY: Record<BlockedReason, { title: string; cause: string; fix: z.infer<typeof RabbitNeedFixKindSchema> }> = {
  grant_revoked: { title: "Access was taken away", cause: "A connection it was using no longer lets it act.", fix: "grant" },
  policy_denied: { title: "A rule stopped it", cause: "Your approval rules don't allow this step.", fix: "grant" },
  budget_exhausted: { title: "Out of budget for today", cause: "It reached its daily budget.", fix: "raise_budget" },
  funds_unavailable: { title: "No AI credit left", cause: "Matrix AI credit ran out. Use your own key or add credit.", fix: "raise_budget" },
  root_unavailable: { title: "Its workspace is missing", cause: "The folder it works in isn't reachable.", fix: "retry_task" },
  tool_unavailable: { title: "A tool isn't available", cause: "A tool it needs is turned off or missing.", fix: "connect" },
  model_unavailable: { title: "Its model isn't available", cause: "The AI model it uses can't be reached.", fix: "retry_task" },
  capacity_unavailable: { title: "Its computer is busy", cause: "No capacity to run right now.", fix: "start_computer" },
  deadline_reached: { title: "A task ran out of time", cause: "It stopped at its deadline.", fix: "retry_task" },
};

export function blockedTaskItem(input: { taskId: string; chatId: string; reason: BlockedReason; since: string }): RabbitNeedsYouItem {
  const copy = BLOCKED_COPY[input.reason];
  const need = BLOCKED_REASON_NEED[input.reason];
  return { itemId: input.taskId, need: need === "retry_task" ? null : need, title: copy.title, cause: copy.cause,
    fix: { kind: copy.fix, chatId: input.chatId }, since: input.since };
}
