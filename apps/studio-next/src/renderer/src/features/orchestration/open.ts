import { useWorkspace } from "@/platform/workspace";

export const ORCHESTRATOR_TAB = "orchestrator";
export const GOAL_TAB = "goal";

/** The orchestrator's lane (94.1): one tab, on the main computer where goals live. */
export function openOrchestrator(): string {
  return useWorkspace.getState().openTab({ id: "orchestrator", kind: ORCHESTRATOR_TAB, title: "orchestrator · pi", computer: "primary", params: {} });
}

/** A goal's page (94.5-94.7): Overview, Agents, Timeline, Results; Limits and Pause in the header. */
export function openGoalTab(goalId: string, title: string, tab: "overview" | "agents" | "timeline" | "results" = "overview"): string {
  return useWorkspace.getState().openTab({ id: `goal-${goalId}`.slice(0, 160), kind: GOAL_TAB, title, computer: "primary", params: { goalId, view: tab } });
}
