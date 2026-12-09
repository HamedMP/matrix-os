import type { RabbitNeeds, RabbitState, RabbitSummary } from "@matrix-os/contracts/rabbits";
import type { PillTone } from "@matrix-os/studio-ui";

/** Pure derivations for the Rabbits screens (R.1, R.2, R.13). Shared by sidebar, gallery and profile. */

export const STATE_PILL: Record<RabbitState, { label: string; tone: PillTone }> = {
  working: { label: "Working", tone: "working" },
  needs_you: { label: "Needs you", tone: "needs-you" },
  hatching: { label: "Hatching", tone: "info" },
  paused: { label: "Paused", tone: "neutral" },
  idle: { label: "Idle", tone: "neutral" },
  offline: { label: "Computer off", tone: "failed" },
  error: { label: "Failed", tone: "failed" },
};

/** Sidebar dot after the name: live states get colour, the rest stay grey. */
export function dotTone(state: RabbitState): "working" | "needs-you" | "failed" | "idle" {
  if (state === "working" || state === "hatching") return "working";
  if (state === "needs_you") return "needs-you";
  if (state === "error" || state === "offline") return "failed";
  return "idle";
}

/** "$0.40" for priced spend, the account for paid-through, nothing at all when unknown (never "$0.00"). */
export function todayCost(today: RabbitSummary["today"]): string | null {
  if (today.kind === "usd") return `$${(today.microUsd / 1_000_000).toFixed(2)}`;
  if (today.kind === "paid_through") return today.account;
  return null;
}

/** Short computer name for sub-lines: "Main", "This Mac", "build-server", "Everywhere". */
export function homeShort(home: RabbitSummary["home"]): string {
  const label = home.label.trim();
  if (/^main computer$/i.test(label)) return "Main";
  return label;
}

export function subLine(rabbit: Pick<RabbitSummary, "career" | "home">): string {
  return `${rabbit.career} · ${homeShort(rabbit.home)}`;
}

const NEED_LABEL = { information: "Information", permissions: "Permissions", budget: "Budget", access: "Access" } as const;

/** The meters that have a value, in contract order. A meter without data is left out, not drawn empty. */
export function needMeters(needs: RabbitNeeds | undefined): Array<{ kind: keyof typeof NEED_LABEL; label: string; percent: number; blocking: boolean }> {
  if (!needs) return [];
  return (Object.keys(NEED_LABEL) as Array<keyof typeof NEED_LABEL>).flatMap((kind) => {
    const meter = needs[kind];
    return meter.value === null ? [] : [{ kind, label: NEED_LABEL[kind], percent: meter.value, blocking: meter.blocking }];
  });
}

/** One "Needs" number for the card: the lowest meter (the one that stops work first); null with no data. */
export function needsSummary(needs: RabbitNeeds | undefined): number | null {
  const meters = needMeters(needs);
  if (meters.length === 0) return null;
  return Math.min(...meters.map((meter) => meter.percent));
}

export interface RabbitGroups {
  mine: RabbitSummary[];
  org: RabbitSummary[];
}

/** Personal first with The rabbit on top, then org rabbits; otherwise the order they were hatched in. */
export function groupRabbits(rabbits: readonly RabbitSummary[], query = ""): RabbitGroups {
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? rabbits.filter((rabbit) => `${rabbit.name} ${rabbit.career} ${rabbit.home.label} ${rabbit.role ?? ""}`.toLowerCase().includes(needle))
    : [...rabbits];
  const order = (a: RabbitSummary, b: RabbitSummary) => Number(b.isMatrixRabbit) - Number(a.isMatrixRabbit) || a.createdAt.localeCompare(b.createdAt);
  return {
    mine: visible.filter((rabbit) => rabbit.scope === "personal").sort(order),
    org: visible.filter((rabbit) => rabbit.scope === "org").sort(order),
  };
}

export function countLine(groups: RabbitGroups): string {
  const mine = `${groups.mine.length} ${groups.mine.length === 1 ? "rabbit" : "rabbits"}`;
  return groups.org.length ? `${mine} · ${groups.org.length} org ${groups.org.length === 1 ? "rabbit" : "rabbits"}` : mine;
}

const AUTONOMY = { ask_all: "Ask first", ask_risky: "Ask when risky", act_report: "Act and report", full: "Full" } as const;
export function autonomyLabel(autonomy: keyof typeof AUTONOMY): string {
  return AUTONOMY[autonomy];
}

/** Short date like "Dec 6" in the viewer's locale. */
export function shortDate(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
