import type { GoalDetail, GoalRowState } from "@matrix-os/contracts/agents-mission";
import type { PillTone } from "@matrix-os/studio-ui";

/** Section 94 view models: the plan card (94.1), the goal header (94.5/94.7) and limits (94.6). Pure. */

type Plan = NonNullable<GoalDetail["plan"]>;

export const HARNESS_LABEL: Record<string, string> = {
  claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi", agy: "Antigravity", antigravity: "Antigravity", hermes: "Hermes", openclaw: "OpenClaw",
};

export interface PlanRow { index: number; harness: string; label: string; count: number; computers: string[] }

/**
 * One row per harness in the mix, with the computers its agents land on (round-robin over the
 * plan's computers, the same placement Approve uses).
 */
export function planRows(plan: Pick<Plan, "agentMix" | "computerIds">, nameOf: (id: string) => string): PlanRow[] {
  const ids = plan.computerIds.length ? plan.computerIds : ["primary"];
  let slot = 0;
  return plan.agentMix.map((entry, index) => {
    const computers: string[] = [];
    for (let n = 0; n < entry.count; n += 1) {
      const name = nameOf(ids[slot % ids.length]!);
      slot += 1;
      if (!computers.includes(name)) computers.push(name);
    }
    return { index: index + 1, harness: entry.harness, label: HARNESS_LABEL[entry.harness] ?? entry.harness, count: entry.count, computers };
  });
}

export function totalAgents(plan: Pick<Plan, "agentMix">): number {
  return plan.agentMix.reduce((sum, entry) => sum + entry.count, 0);
}

/** "$25 cap" / "No cap". */
export function budgetLabel(budgetMinor: number | null): string {
  if (budgetMinor === null) return "No cap";
  const dollars = budgetMinor / 100;
  return `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)} cap`;
}

/** "~3 h" / "Until done". */
export function hoursLabel(maxHours: number | null): string {
  return maxHours === null ? "Until done" : `~${maxHours} h`;
}

export function specName(path: string | null | undefined): string | null {
  if (!path) return null;
  return path.split("/").filter(Boolean).pop() ?? null;
}

export const GOAL_PILL: Record<GoalRowState, { label: string; tone: PillTone }> = {
  on_track: { label: "On track", tone: "info" },
  needs_you: { label: "Needs you", tone: "needs-you" },
  stalled: { label: "Stalled", tone: "needs-you" },
  failed: { label: "Failed", tone: "failed" },
  done: { label: "Done", tone: "done" },
};

/** The orchestration state as a pill: a paused goal reads Paused whatever its row state. */
export function goalPill(detail: Pick<GoalDetail, "goal" | "orchestration">): { label: string; tone: PillTone } {
  if (detail.orchestration?.state === "paused" || detail.orchestration?.allPaused) return { label: "Paused", tone: "needs-you" };
  if (detail.orchestration?.state === "awaiting_approval") return { label: "Needs approval", tone: "needs-you" };
  if (detail.orchestration?.state === "expired") return { label: "Expired", tone: "neutral" };
  return GOAL_PILL[detail.goal.state];
}

/** Plans waiting for the owner: created with a plan, not approved, no workers yet. */
export function awaitingApproval<T extends { detail: Pick<GoalDetail, "plan" | "orchestration"> | null; started: boolean }>(entries: readonly T[]): T[] {
  return entries.filter((entry) => entry.detail?.plan && !entry.started && entry.detail.orchestration?.state !== "expired");
}

/** Clamp a stepper value to 1..max (94.6 caps). */
export function stepCap(value: number, delta: number, max: number): number {
  return Math.min(max, Math.max(1, value + delta));
}

/** "$40" typed into New cap → minor units, or null when it isn't a positive amount within the Board's $50 limit. */
export function parseCap(text: string): number | null {
  const match = /^\s*\$?\s*(\d{1,4})(?:\.(\d{1,2}))?\s*$/.exec(text);
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? "0").padEnd(2, "0"));
  return minor > 0 && minor <= 5000 ? minor : null;
}
