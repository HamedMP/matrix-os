import type { RunningCard } from "./running-model";

/** Broadcast to many agents (3c.6 `3096:50432`): one message to every selected live agent. Pure. */

/** At most this many agents in one send (bounded fan-out). */
export const BROADCAST_MAX = 24;
export const BROADCAST_TEXT_MAX = 4000;

export function canBroadcast(card: Pick<RunningCard, "status">): boolean {
  return card.status === "working" || card.status === "needs-you" || card.status === "idle";
}

export function toggleSelected(selected: readonly string[], id: string): string[] {
  if (selected.includes(id)) return selected.filter((entry) => entry !== id);
  return selected.length >= BROADCAST_MAX ? [...selected] : [...selected, id];
}

export function broadcastTargets(cards: readonly RunningCard[], selected: readonly string[]): Array<{ slot: string; nodeId: string; title: string }> {
  const wanted = new Set(selected);
  return cards.filter((card) => wanted.has(card.id) && canBroadcast(card)).slice(0, BROADCAST_MAX)
    .map((card) => ({ slot: card.slot, nodeId: card.nodeId, title: card.title }));
}

export function broadcastNotice(total: number, failed: number): { tone: "success" | "error"; title: string; body?: string } {
  const noun = (n: number) => `${n} ${n === 1 ? "agent" : "agents"}`;
  if (!failed) return { tone: "success", title: `Sent to ${noun(total)}` };
  return { tone: "error", title: `Sent to ${total - failed} of ${noun(total)}`, body: "Some computers didn't answer. Try again for the rest." };
}
