import type { Budget, Budgets } from "@matrix-os/contracts/ai-accounts";

/** 11.3 Budgets & forecast (`3096:50786`): the chart series and the header verdict, from `GET /api/ai/budgets`. */

export const usd = (micro: number) => micro / 1_000_000;

export interface ForecastChart { values: Array<number | null>; dashedFrom: number | null; days: number }

/**
 * Month-to-date cumulative spend, then a straight dashed line to the forecast on the last day of
 * the month. Every day of the month has a slot, so the x axis is the whole month.
 */
export function forecastChart(budgets: Pick<Budgets, "period" | "daily" | "forecastMicroUsd">): ForecastChart {
  const [year, month] = budgets.period.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const values: Array<number | null> = Array.from({ length: days }, () => null);
  for (const day of budgets.daily) {
    const index = Number(day.day.slice(8, 10)) - 1;
    if (index >= 0 && index < days) values[index] = usd(day.cumulativeMicroUsd);
  }
  const last = values.reduce<number>((at, value, index) => (value != null ? index : at), -1);
  if (last < 0 || budgets.forecastMicroUsd == null || last === days - 1) return { values, dashedFrom: null, days };
  const from = values[last]!;
  const to = usd(budgets.forecastMicroUsd);
  for (let index = last + 1; index < days; index += 1) values[index] = from + ((to - from) * (index - last)) / (days - 1 - last);
  return { values, dashedFrom: last, days };
}

export type Verdict = { tone: "info" | "needs-you" | "failed"; text: string } | null;

/** "On track to $2,890 by Dec 31", or the warning when the forecast passes the all-usage cap. */
export function verdict(budgets: Budgets, formatUsd: (value: number) => string): Verdict {
  if (budgets.forecastMicroUsd == null) return null;
  const owner = budgets.budgets.find((budget) => budget.scope === "owner");
  const [year, month] = budgets.period.split("-").map(Number) as [number, number];
  const end = new Date(Date.UTC(year, month, 0)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  if (owner && budgets.spentMicroUsd != null && budgets.spentMicroUsd >= owner.capMicroUsd) return { tone: "failed", text: `Cap reached · ${formatUsd(usd(budgets.spentMicroUsd))}` };
  if (owner && budgets.forecastMicroUsd > owner.capMicroUsd) return { tone: "needs-you", text: `Over cap by ${end} · ${formatUsd(usd(budgets.forecastMicroUsd))}` };
  return { tone: "info", text: `On track to ${formatUsd(usd(budgets.forecastMicroUsd))} by ${end}` };
}

/** The write body for one cap added, changed or removed; the rest keep their order. */
export function withBudget(list: readonly Budget[], next: Budget | null, replacing: Pick<Budget, "scope" | "scopeId"> | null): Budget[] {
  const strip = (budget: Budget): Budget => ({ scope: budget.scope, scopeId: budget.scopeId, label: budget.label, capMicroUsd: budget.capMicroUsd, onCap: budget.onCap });
  const same = (a: Pick<Budget, "scope" | "scopeId">, b: Pick<Budget, "scope" | "scopeId">) => a.scope === b.scope && a.scopeId === b.scopeId;
  const rest = list.map(strip).filter((budget) => !(replacing && same(budget, replacing)) && !(next && same(budget, next)));
  if (!next) return rest;
  const at = replacing ? list.findIndex((budget) => same(budget, replacing)) : -1;
  if (at < 0) return [...rest, strip(next)];
  rest.splice(Math.min(at, rest.length), 0, strip(next));
  return rest;
}

/** Turns a typed name into a scope id the gateway accepts ("Matrix OS" -> "matrix-os"). */
export function scopeIdFor(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "project";
}
