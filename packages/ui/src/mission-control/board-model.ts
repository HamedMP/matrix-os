import { GOAL_ROW_STATES, type GoalRowState, type GoalSummary, type ProgramSummary, type UsageLevel } from "@matrix-os/contracts/agents-mission";
import type { PillTone } from "../studio/primitives/primitive-model.js";
import type { StudioStatusKind } from "../studio/icon-map.js";

const RANK = new Map<GoalRowState, number>(GOAL_ROW_STATES.map((state, index) => [state, index]));

/** Board order (MC-1): failed > needs-you > stalled > done > on-track, then most recent first (stable on ties). */
export function sortGoals(goals: readonly GoalSummary[]): GoalSummary[] {
  return [...goals].sort((a, b) => (RANK.get(a.state)! - RANK.get(b.state)!) || (Date.parse(b.stamp.observedAt) - Date.parse(a.stamp.observedAt)));
}

export const GOAL_STATE_LABEL: Record<GoalRowState, string> = { failed: "failed", needs_you: "need you", stalled: "stalled", done: "done", on_track: "on track" };
export const GOAL_STATE_TONE: Record<GoalRowState, PillTone> = { failed: "failed", needs_you: "needs-you", stalled: "needs-you", done: "done", on_track: "info" };
export const GOAL_STATE_STATUS: Record<GoalRowState, StudioStatusKind> = { failed: "failed", needs_you: "needs-you", stalled: "needs-you", done: "done", on_track: "working" };

/** Header pills, non-zero only ("11 on track · 2 stalled · 3 need you · 1 failed"). */
export function programCountPills(program: ProgramSummary): Array<{ state: GoalRowState; text: string }> {
  const order: GoalRowState[] = ["on_track", "stalled", "needs_you", "failed"];
  return order.filter((state) => program.counts[state] > 0).map((state) => ({ state, text: `${program.counts[state]} ${GOAL_STATE_LABEL[state]}` }));
}

export const USAGE_TONE: Record<UsageLevel, PillTone> = { ok: "done", warn: "needs-you", critical: "failed", out: "failed" };

/** "—" for unknown values: never 0, never a check mark (MC liveness rule). */
export function pct(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)}%`;
}
