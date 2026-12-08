import type { Broadcast, BroadcastRecipient } from "@matrix-os/contracts/agents-orchestration";

export interface BroadcastTarget { computerId: string; nodeId: string; name: string }
export interface BroadcastResult { computerId: string; broadcast: Broadcast }

const FAILURE: Record<NonNullable<BroadcastRecipient["failure"]>, string> = { not_found: "not found", not_live: "not running", send_failed: "could not deliver" };

/** "Sent to 2 of 3": counted from each agent's outcome, never "all" unless every one arrived. */
export function broadcastSummary(results: readonly BroadcastResult[]): string {
  const recipients = results.flatMap((result) => result.broadcast.recipients);
  return `Sent to ${recipients.filter((r) => r.state === "delivered").length} of ${recipients.length}`;
}

/** The agents that did not get it, with why. */
export function broadcastProblems(results: readonly BroadcastResult[]): string[] {
  return results.flatMap((result) => result.broadcast.recipients.filter((r) => r.state !== "delivered").map((r) =>
    `${r.name}: ${r.state === "uncertain" ? "may not have arrived" : r.failure ? FAILURE[r.failure] : "waiting"}`));
}

/** Recipients a deliberate Send again can reach: failed (except unknown agents) and uncertain. */
export function resendable(result: BroadcastResult): string[] {
  return result.broadcast.recipients.filter((r) => r.state === "uncertain" || (r.state === "failed" && r.failure !== "not_found")).map((r) => r.nodeId);
}

export function groupTargets(targets: readonly BroadcastTarget[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const target of targets) groups.set(target.computerId, [...(groups.get(target.computerId) ?? []), target.nodeId]);
  return groups;
}
