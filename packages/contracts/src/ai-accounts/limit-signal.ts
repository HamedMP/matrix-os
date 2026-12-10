import { z } from "zod/v4";
import { PoolHarnessSchema, isAutoSwitchTarget, type AccountPool, type PoolMember } from "./pool.js";

/**
 * A harness hit an account limit (spec 2792 LC-19; schema by WS-15, emitted
 * by WS-4's watchdog at the session's next turn boundary, never mid-turn).
 * `limitEventId` makes the decision idempotent per session.
 */
export const HarnessLimitSignalSchema = z.object({
  sessionRef: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:/-]+$/),
  harness: PoolHarnessSchema,
  /** The pool member the session ran on; null when it ran outside the pool. */
  memberId: z.uuid().nullable(),
  limitEventId: z.uuid(),
  window: z.enum(["5h", "week", "unknown"]),
  resetsAt: z.iso.datetime().nullable(),
  model: z.string().min(1).max(64),
  observedAt: z.iso.datetime(),
}).strict();
export type HarnessLimitSignal = z.infer<typeof HarnessLimitSignalSchema>;

export const SWITCH_OUTCOMES = ["switched", "exhausted", "asked", "handoff"] as const;
export interface AccountResumeRequest {
  eventId: string;
  sessionRef: string;
  harness: HarnessLimitSignal["harness"];
  memberId: string;
  model: string;
}

export const AccountSwitchEventSchema = z.object({
  id: z.uuid(),
  sessionRef: z.string().min(1).max(128),
  limitEventId: z.uuid(),
  harness: PoolHarnessSchema,
  fromMemberId: z.uuid().nullable(),
  toMemberId: z.uuid().nullable(),
  /** The account label the session moved to, for the toast. */
  toLabel: z.string().max(64).nullable(),
  model: z.string().min(1).max(64),
  outcome: z.enum(SWITCH_OUTCOMES),
  resetsAt: z.iso.datetime().nullable(),
  decidedAt: z.iso.datetime(),
  undoneAt: z.iso.datetime().nullable(),
  fromLabel: z.string().max(64).nullable().optional(),
  window: HarnessLimitSignalSchema.shape.window.optional(),
  resumedAt: z.iso.datetime().nullable().optional(),
  resumeAvailable: z.boolean().optional(),
}).strict();
export type AccountSwitchEvent = z.infer<typeof AccountSwitchEventSchema>;

export type SwitchDecision =
  | { outcome: "switched"; to: PoolMember }
  | { outcome: "exhausted" | "asked" | "handoff"; to: null };

/**
 * What happens at a limit. `ask` and `handoff` defer to the owner or WS-4.
 * `switch` moves to the next enabled member after the current one (in
 * fallback order, then from the top) that is an automatic target (never a
 * personal subscription) and not known to be unavailable. Nothing left:
 * exhausted. Automatic switching also needs `account_pool_autoswitch`.
 */
export function decideSwitch(input: {
  pool: AccountPool;
  signal: Pick<HarnessLimitSignal, "memberId">;
  autoSwitchEnabled: boolean;
  unavailable?: ReadonlySet<string>;
}): SwitchDecision {
  const { pool } = input;
  if (pool.onLimit === "handoff") return { outcome: "handoff", to: null };
  if (pool.onLimit === "ask" || !input.autoSwitchEnabled) return { outcome: "asked", to: null };
  const next = nextPoolMember(pool, input.signal.memberId, input.unavailable);
  if (next && (pool.askBeforePayAsYouGo ?? true) && (next.kind === "api_key" || next.kind === "matrix_credit")) {
    return { outcome: "asked", to: null };
  }
  return next ? { outcome: "switched", to: next } : { outcome: "exhausted", to: null };
}

export function nextPoolMember(pool: AccountPool, memberId: string | null, unavailable?: ReadonlySet<string>): PoolMember | undefined {
  const members = [...pool.members].sort((a, b) => a.position - b.position);
  const current = members.findIndex((member) => member.id === memberId);
  const ordered = current >= 0 ? [...members.slice(current + 1), ...members.slice(0, current)] : members;
  return ordered.find((member) =>
    member.enabled && !member.observedLimit && isAutoSwitchTarget(member.kind) && member.id !== memberId && !unavailable?.has(member.id));
}
