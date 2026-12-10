/** Events, pure logic. Dates are local `YYYY-MM-DD`; weeks start on Monday. */

export interface EventItem {
  id: string;
  title: string;
  date: string;
  time: string;
  place: string;
  notes: string;
}

const DAY_MS = 86_400_000;
const toUtc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function todayLocal(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function weekStart(day: string): string {
  const weekday = (new Date(toUtc(day)).getUTCDay() + 6) % 7; // Monday = 0
  return fromUtc(toUtc(day) - weekday * DAY_MS);
}

/** Upcoming events (today onwards) in "This week", "Next week" and "Later"; empty groups are left out. */
export function groupEvents<T extends EventItem>(events: readonly T[], today: string): Array<{ label: string; items: T[] }> {
  const thisWeek = weekStart(today);
  const nextWeek = fromUtc(toUtc(thisWeek) + 7 * DAY_MS);
  const afterNext = fromUtc(toUtc(thisWeek) + 14 * DAY_MS);
  const upcoming = events.filter((event) => event.date >= today)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const groups = [
    { label: "This week", items: upcoming.filter((event) => event.date < nextWeek) },
    { label: "Next week", items: upcoming.filter((event) => event.date >= nextWeek && event.date < afterNext) },
    { label: "Later", items: upcoming.filter((event) => event.date >= afterNext) },
  ];
  return groups.filter((group) => group.items.length > 0);
}

export function monthDay(day: string, locale?: string): { month: string; day: string } {
  const date = new Date(toUtc(day));
  return { month: date.toLocaleString(locale, { month: "short", timeZone: "UTC" }).toUpperCase(), day: String(date.getUTCDate()) };
}
