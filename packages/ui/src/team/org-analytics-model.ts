import type { OrgUsage } from "@matrix-os/contracts";

/** Frame 33.1 Org analytics (spec 2789 R-10): derived once, shared by every renderer. Facts only. */

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function currentUsageMonth(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthLabel(month: string): string {
  const [year, value] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, value - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function shiftMonth(month: string, delta: number): string {
  const [year, value] = month.split("-").map(Number) as [number, number];
  return currentUsageMonth(new Date(Date.UTC(year, value - 1 + delta, 1)));
}

export type OrgAnalyticsView =
  | { kind: "empty"; message: "Not enough activity yet" }
  | {
    kind: "ready";
    cards: Array<{ label: string; value: string; detail: string }>;
    rows: Array<{ actorId: string; name: string; spend: string; requests: string }>;
    note: string;
  };

/** With no activity there are no tiles at all: never zero-valued KPIs (R-10). */
export function deriveOrgAnalytics(usage: OrgUsage): OrgAnalyticsView {
  if (usage.activePeople === 0) return { kind: "empty", message: "Not enough activity yet" };
  return {
    kind: "ready",
    cards: [
      { label: "Matrix AI spend", value: formatUsd(usage.totalCents), detail: monthLabel(usage.month) },
      { label: "People using AI", value: usage.activePeople.toLocaleString("en-US"), detail: `of ${usage.memberCount.toLocaleString("en-US")} members` },
      { label: "Requests", value: usage.requests.toLocaleString("en-US"), detail: "settled this month" },
    ],
    rows: usage.people.map((person) => ({
      actorId: person.actorId,
      name: person.name ?? "Unknown member",
      spend: formatUsd(person.spendCents),
      requests: person.requests.toLocaleString("en-US"),
    })),
    note: "Spend on Matrix AI by each member, including personal use. Runs on their own AI accounts aren't counted.",
  };
}
