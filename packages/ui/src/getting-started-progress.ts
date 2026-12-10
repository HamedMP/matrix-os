import type { GettingStartedRow } from "@matrix-os/contracts";
import { checklistProgress } from "./studio/model/checklist-facts.js";

/** Share of the checklist done, clamped to 0..1. */
export function gettingStartedFraction(completed: number, total: number): number {
  return total > 0 ? Math.min(1, Math.max(0, completed / total)) : 0;
}

/** The checklist stays reachable while setup is unfinished, and while it is still open. */
export function shouldShowGettingStartedPill({ loaded, completed, total, open }: {
  loaded: boolean; completed: number; total: number; open: boolean;
}): boolean {
  return open || (loaded && completed < total);
}

/** First step the owner can act on; a step whose status is unknown only when nothing else is left. */
export function gettingStartedNextStep(rows: readonly { label: string; status: string }[]): string | null {
  return rows.find((row) => row.status === "incomplete")?.label
    ?? rows.find((row) => row.status !== "complete")?.label
    ?? null;
}

/** In Studio the count and next step both come from its observed first-run facts. */
export function gettingStartedSummary(
  guided: { completedCount: number; total: number; rows: readonly GettingStartedRow[] },
  studioFacts: readonly string[] | null,
) {
  if (studioFacts === null) {
    return { ...guided, next: gettingStartedNextStep(guided.rows), subscription: undefined };
  }
  const { done, total, items, allSet } = checklistProgress(studioFacts);
  // The provider action belongs on the visible Subscriptions row. Keep it among the
  // personalized actions when the completed Studio checklist has disappeared.
  const subscription = allSet ? undefined : guided.rows.find((row) => row.id === "agent");
  return {
    completedCount: done, total, next: items.find((item) => !item.checked)?.todo ?? null,
    rows: subscription ? guided.rows.filter((row) => row !== subscription) : guided.rows, subscription,
  };
}
