import {
  GOAL_ROW_STATES, type FleetAccount, type FleetComputer, type GoalLayer, type GoalRowState, type GoalSummary, type ProgramSummary, type UsageLevel,
} from "@matrix-os/contracts/agents-mission";
import type { PillTone } from "../studio/primitives/primitive-model.js";
import { AGENT_MARK_NAMES, isAgentMarkKind } from "../studio/primitives/primitive-model.js";
import type { StudioStatusKind } from "../studio/icon-map.js";

const RANK = new Map<GoalRowState, number>(GOAL_ROW_STATES.map((state, index) => [state, index]));

/** Board order (MC-1.3): failed > needs-you > stalled > done > on-track, then most recent first (stable on ties). */
export function sortGoals(goals: readonly GoalSummary[]): GoalSummary[] {
  return [...goals].sort((a, b) => (RANK.get(a.state)! - RANK.get(b.state)!) || (Date.parse(b.stamp.observedAt) - Date.parse(a.stamp.observedAt)));
}

/** Rows shown before "+9 goals · 4 done" (85.1). */
export const BOARD_VISIBLE_ROWS = 8;

export const GOAL_STATE_LABEL: Record<GoalRowState, string> = { failed: "failed", needs_you: "need you", stalled: "stalled", done: "done", on_track: "on track" };
export const GOAL_STATE_TONE: Record<GoalRowState, PillTone> = { failed: "failed", needs_you: "needs-you", stalled: "needs-you", done: "done", on_track: "info" };
export const GOAL_STATE_STATUS: Record<GoalRowState, StudioStatusKind> = { failed: "failed", needs_you: "needs-you", stalled: "needs-you", done: "done", on_track: "working" };

/** Header pills, non-zero only ("11 on track · 2 stalled · 3 need you · 1 failed"). */
export function programCountPills(program: ProgramSummary): Array<{ state: GoalRowState; text: string }> {
  const order: GoalRowState[] = ["on_track", "stalled", "needs_you", "failed"];
  return order.filter((state) => program.counts[state] > 0).map((state) => ({ state, text: `${program.counts[state]} ${GOAL_STATE_LABEL[state]}` }));
}

/** "+9 goals · 4 done" under the visible rows. */
export function hiddenGoalsLine(goals: readonly GoalSummary[], visible: number): string | null {
  const hidden = goals.slice(visible);
  if (hidden.length === 0) return null;
  const done = hidden.filter((goal) => goal.state === "done").length;
  return `+${hidden.length} goals${done > 0 ? ` · ${done} done` : ""}`;
}

export const USAGE_TONE: Record<UsageLevel, PillTone> = { ok: "done", warn: "needs-you", critical: "failed", out: "failed" };

/** "—" for unknown values: never 0, never a check mark (MC liveness rule). */
export function pct(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)}%`;
}

/** Short age: "now", "12m", "3h", "2d". */
export function age(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "—";
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1_440)}d`;
}

/** "5m ago", or "just now" under a minute (never "now ago"). */
export function ago(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "—";
  const value = age(iso, now);
  return value === "now" ? "just now" : `${value} ago`;
}

/** "1 goal", "0 agents", "3 computers". */
export function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Time until a reset: "48m", "4h", or a weekday once it is 12 hours or more away ("Thu"). */
export function untilReset(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "—";
  const minutes = Math.round((Date.parse(iso) - now.getTime()) / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 12) return `${Math.round(minutes / 60)}h`;
  return WEEKDAYS[new Date(iso).getUTCDay()]!;
}

export function harnessName(harness: string | null): string {
  if (!harness) return "Agent";
  if (harness === "agy") return AGENT_MARK_NAMES.antigravity;
  return isAgentMarkKind(harness) ? AGENT_MARK_NAMES[harness] : harness;
}

/** One strip chip per harness at its highest 5-hour use (85.1 "Claude 35% · Codex 18% · Gemini 40%"). */
export function harnessUsage(accounts: readonly FleetAccount[]): Array<{ harness: string; label: string; pct: number | null; level: UsageLevel }> {
  const byHarness = new Map<string, FleetAccount>();
  for (const account of accounts) {
    const prev = byHarness.get(account.harness);
    if (!prev || (account.fiveHourPct ?? -1) > (prev.fiveHourPct ?? -1)) byHarness.set(account.harness, account);
  }
  return [...byHarness.values()].map((account) => ({
    harness: account.harness, label: account.harness === "antigravity" ? "Gemini" : harnessName(account.harness), pct: account.stale ? null : account.fiveHourPct, level: account.level,
  }));
}

export function computerLoadLine(computer: FleetComputer, now: Date = new Date()): string {
  if (computer.state === "offline") return `Offline · ${age(computer.lastSeenAt, now)}`;
  const cpu = `CPU ${pct(computer.cpuPct)}${computer.saturatedSince ? ` (${age(computer.saturatedSince, now)})` : ""}`;
  return `${cpu} · RAM ${pct(computer.ramPct)}`;
}

export function gb(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

export function money(minor: number): string {
  return minor % 100 === 0 ? `$${minor / 100}` : `$${(minor / 100).toFixed(2)}`;
}

/** Right-hand state of a goal-drawer layer row: "merged", "5/5 · CI ✓ · ready", "3/5 · 2 findings", "not started". */
export function layerStateLine(layer: GoalLayer, findingsOnPr: number): string {
  if (layer.state === "merged") return "merged";
  if (layer.state === "planned") return "not started";
  if (layer.state === "abandoned") return "abandoned";
  const score = layer.reviewScore === null ? "—" : `${layer.reviewScore}/5`;
  const ci = layer.ci === "pass" ? "CI ✓" : layer.ci === "fail" ? "CI ✗" : layer.ci === "running" ? "CI running" : "CI —";
  if (layer.state === "review" && layer.ci === "pass" && layer.reviewScore === 5) return `${score} · ${ci} · ready`;
  if (findingsOnPr > 0) return `${score} · ${findingsOnPr} finding${findingsOnPr === 1 ? "" : "s"}`;
  return `${score} · ${ci}`;
}
