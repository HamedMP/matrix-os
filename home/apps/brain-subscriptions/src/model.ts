/** Subscriptions, pure logic. Dates are local calendar days as `YYYY-MM-DD`; money is integer minor units. */

export type Cadence = "monthly" | "yearly";

export interface Subscription {
  id: string;
  name: string;
  amountMinor: number;
  currency: string;
  cadence: Cadence;
  /** The next (or last known) renewal day. */
  renewsOn: string;
  remindDaysBefore: number;
  cancelUrl: string;
  /** Manual "I use this" evidence; null means no evidence, shown as "—". */
  usedOn: string | null;
}

export interface CurrencyTotal {
  currency: string;
  monthlyMinor: number;
  monthlyCount: number;
  yearlyMinor: number;
  yearlyCount: number;
}

const DAY_MS = 86_400_000;
const toUtc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function isDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && fromUtc(toUtc(value)) === value;
}

export function todayLocal(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

/** Totals per currency, in first-seen order. Currencies are never added together (no FX). */
export function totalsByCurrency(subs: readonly Subscription[]): CurrencyTotal[] {
  const totals = new Map<string, CurrencyTotal>();
  for (const sub of subs) {
    const total = totals.get(sub.currency) ?? { currency: sub.currency, monthlyMinor: 0, monthlyCount: 0, yearlyMinor: 0, yearlyCount: 0 };
    if (sub.cadence === "monthly") { total.monthlyMinor += sub.amountMinor; total.monthlyCount++; }
    else { total.yearlyMinor += sub.amountMinor; total.yearlyCount++; }
    totals.set(sub.currency, total);
  }
  return [...totals.values()];
}

function addMonths(day: string, months: number, anchorDay: number): string {
  const [y, m] = day.split("-").map(Number) as [number, number, number];
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = index % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromUtc(Date.UTC(year, month, Math.min(anchorDay, last)));
}

/** The first renewal on or after `today`, keeping the original day of month (clamped to month ends). */
export function nextRenewal(renewsOn: string, cadence: Cadence, today: string): string {
  const anchor = Number(renewsOn.slice(8, 10));
  let next = renewsOn;
  for (let i = 0; next < today && i < 1200; i++) next = addMonths(renewsOn, (i + 1) * (cadence === "monthly" ? 1 : 12), anchor);
  return next;
}

export function renewingWithin(subs: readonly Subscription[], today: string, days: number): Subscription[] {
  return subs
    .map((sub) => ({ sub, next: nextRenewal(sub.renewsOn, sub.cadence, today) }))
    .filter(({ next }) => daysBetween(today, next) <= days)
    .sort((a, b) => a.next.localeCompare(b.next))
    .map(({ sub }) => sub);
}

export function renewalsByMonth(subs: readonly Subscription[], today: string, days: number): Array<{ month: string; items: Array<{ sub: Subscription; next: string }> }> {
  const groups = new Map<string, Array<{ sub: Subscription; next: string }>>();
  const rows = subs.map((sub) => ({ sub, next: nextRenewal(sub.renewsOn, sub.cadence, today) }))
    .filter(({ next }) => daysBetween(today, next) <= days)
    .sort((a, b) => a.next.localeCompare(b.next));
  for (const row of rows) {
    const month = row.next.slice(0, 7);
    groups.set(month, [...(groups.get(month) ?? []), row]);
  }
  return [...groups.entries()].map(([month, items]) => ({ month, items }));
}

export function lastUsedLabel(sub: Pick<Subscription, "usedOn">, today: string): string {
  if (!sub.usedOn) return "—";
  const days = daysBetween(sub.usedOn, today);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${days} days ago`;
}

/** "Not used lately": evidence exists and is older than the threshold. Without evidence we never claim it. */
export function notUsedLately(sub: Pick<Subscription, "usedOn">, today: string, thresholdDays = 45): boolean {
  return sub.usedOn !== null && daysBetween(sub.usedOn, today) > thresholdDays;
}

/** A cancel page link only for credential-free https URLs; otherwise just the domain as text. */
export function safeCancelLink(raw: string): { kind: "link"; href: string; domain: string } | { kind: "domain"; domain: string } | null {
  if (!raw.trim()) return null;
  let url: URL;
  try { url = new URL(raw.trim()); } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.protocol !== "https:" || url.username || url.password) return { kind: "domain", domain: url.hostname };
  return { kind: "link", href: url.href, domain: url.hostname };
}

export function formatMoney(minor: number, currency: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(minor / 100);
  } catch (error: unknown) {
    if (error instanceof RangeError) return `${(minor / 100).toFixed(2)} ${currency}`;
    throw error;
  }
}

export function parseAmountToMinor(text: string): number | null {
  const normalized = text.trim().replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}
