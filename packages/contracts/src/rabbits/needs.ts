import { z } from "zod/v4";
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
  const meters = RABBIT_NEED_KINDS.flatMap((kind) => needs[kind].value === null ? [] : [{ kind, value: needs[kind].value!, blocking: needs[kind].blocking }]);
  if (meters.length === 0) return null;
  return meters.reduce((low, next) => (next.blocking && !low.blocking) || (next.blocking === low.blocking && next.value < low.value) ? next : low);
}

export function anyNeedBlocking(needs: RabbitNeeds): boolean {
  return RABBIT_NEED_KINDS.some((kind) => needs[kind].blocking);
}
