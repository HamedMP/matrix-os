import type { GoalRowState, GoalSummary, ProgramSummary } from "@matrix-os/contracts/agents-mission";
import type { AgentStatus, PillTone } from "@matrix-os/studio-ui";

/** Board goal rows (85.1 `3315:280850`): status glyph, tint and the header counts. */
export const GOAL_STATUS: Record<GoalRowState, AgentStatus> = {
  failed: "failed", needs_you: "needs-you", stalled: "needs-you", done: "done", on_track: "working",
};

export function programPills(program: ProgramSummary | null): Array<{ label: string; tone: PillTone }> {
  if (!program) return [];
  const { counts } = program;
  const pills: Array<{ label: string; tone: PillTone }> = [];
  if (counts.on_track) pills.push({ label: `${counts.on_track} on track`, tone: "info" });
  if (counts.stalled) pills.push({ label: `${counts.stalled} stalled`, tone: "needs-you" });
  if (counts.needs_you) pills.push({ label: `${counts.needs_you} need you`, tone: "needs-you" });
  if (counts.failed) pills.push({ label: `${counts.failed} failed`, tone: "failed" });
  return pills;
}

/**
 * "space · 17 goals · 41 agents on 3 computers" (live agents). The header never says fewer agents or goals
 * than the rows under it show. With no live agent yet it says so, instead of "0 agents on 1 computer" over
 * goal rows whose planned team reads "3 agents · 1 computer".
 */
export function programLine(program: ProgramSummary, goals: ReadonlyArray<Pick<GoalSummary, "agentCount">> = []): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const agents = Math.max(program.agentCount, goals.reduce((sum, goal) => sum + goal.agentCount, 0));
  const goalCount = Math.max(program.goalCount, goals.length);
  if (agents === 0) return `space · ${plural(goalCount, "goal")} · no agents running yet`;
  return `space · ${plural(goalCount, "goal")} · ${plural(agents, "agent")} on ${plural(Math.max(1, program.computerCount), "computer")}`;
}

/** Layers bar: fraction done and the bar tone (failed red, stalled orange, else blue). */
export function layerBar(goal: Pick<GoalSummary, "layersDone" | "layersPlanned" | "state">): { pct: number; tone: "failed" | "needs-you" | "working" | "done" } {
  const pct = goal.layersPlanned > 0 ? Math.round((goal.layersDone / goal.layersPlanned) * 100) : 0;
  const tone = goal.state === "failed" ? "failed" : goal.state === "stalled" ? "needs-you" : goal.state === "done" ? "done" : "working";
  return { pct, tone };
}

/** The table's footer: "+9 goals · 4 done · GitHub 2m ago". */
export function boardFooter(shown: number, program: ProgramSummary | null, githubAgo: string | null): string {
  const parts: string[] = [];
  const total = program?.goalCount ?? shown;
  if (total > shown) parts.push(`+${total - shown} goals`);
  if (program?.counts.done) parts.push(`${program.counts.done} done`);
  parts.push(program?.githubConnected === false ? "GitHub not connected" : githubAgo ? `GitHub ${githubAgo} ago` : "GitHub —");
  return parts.join(" · ");
}

export type MixHarness = "claude" | "codex" | "opencode" | "pi" | "agy" | "hermes";
export interface GoalPlan {
  title: string;
  computerIds: string[];
  agentMix: Array<{ harness: MixHarness; count: number }>;
  specPath?: string;
  project?: string;
}

/** One spawn per planned agent, placed round-robin across the chosen computers (85.19 placement, client side). */
export function placements(goalId: string, plan: GoalPlan): Array<{ computer: string; harness: MixHarness; name: string; labels: Record<string, string> }> {
  const out: Array<{ computer: string; harness: MixHarness; name: string; labels: Record<string, string> }> = [];
  const slug = plan.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "goal";
  let index = 0;
  for (const { harness, count } of plan.agentMix) {
    for (let n = 0; n < count && out.length < 16; n += 1) {
      const computer = plan.computerIds[index % plan.computerIds.length]!;
      index += 1;
      out.push({ computer, harness, name: `${slug}-${index}`, labels: { goal: goalId, ...(plan.project ? { project: plan.project } : {}) } });
    }
  }
  return out;
}

/** The brief each worker starts with. */
export function workerTask(plan: GoalPlan, index: number, total: number): string {
  const spec = plan.specPath ? ` Spec: ${plan.specPath}.` : "";
  return `Goal: ${plan.title}.${spec} You are worker ${index + 1} of ${total}; coordinate with the others through matrix agents (label goal).`;
}
