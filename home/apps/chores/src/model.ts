/** Chores rota, pure logic. Days are local `YYYY-MM-DD`; weekday 0 = Monday. */

export interface Chore { id: string; name: string; assignee: string; day: number; weight: number }
export interface Completion { person: string; doneOn: string; weight: number }
export type SwapStatus = "requested" | "accepted" | "declined";
export interface Swap { id: string; choreId: string; withChoreId: string; status: SwapStatus }

const DAY_MS = 86_400_000;
const toUtc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function todayLocal(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function weekDays(today: string): string[] {
  const weekday = (new Date(toUtc(today)).getUTCDay() + 6) % 7;
  const monday = toUtc(today) - weekday * DAY_MS;
  return Array.from({ length: 7 }, (_, i) => fromUtc(monday + i * DAY_MS));
}

/** Each person's share of completed weighted chores this month; null when nothing was done (shown as "No chores done yet"). */
export function fairness(completions: readonly Completion[], month: string): Array<{ person: string; share: number }> | null {
  const totals = new Map<string, number>();
  let all = 0;
  for (const completion of completions) {
    if (!completion.doneOn.startsWith(month) || completion.weight <= 0) continue;
    totals.set(completion.person, (totals.get(completion.person) ?? 0) + completion.weight);
    all += completion.weight;
  }
  if (all === 0) return null;
  return [...totals.entries()].map(([person, weight]) => ({ person, share: weight / all })).sort((a, b) => b.share - a.share);
}

/** Swaps the two chores' assignees. A swap is decided once: anything not "requested" is refused. */
export function acceptSwap(swap: Swap, chores: readonly Chore[]): { ok: true; chores: Chore[] } | { ok: false; reason: "already_decided" | "missing_chore" } {
  if (swap.status !== "requested") return { ok: false, reason: "already_decided" };
  const a = chores.find((chore) => chore.id === swap.choreId);
  const b = chores.find((chore) => chore.id === swap.withChoreId);
  if (!a || !b) return { ok: false, reason: "missing_chore" };
  return { ok: true, chores: chores.map((chore) => chore.id === a.id ? { ...chore, assignee: b.assignee } : chore.id === b.id ? { ...chore, assignee: a.assignee } : chore) };
}
