/** Birthdays & dates, pure logic. Dates are local `YYYY-MM-DD`; reminder instants are UTC ISO strings. */

export type DateKind = "birthday" | "anniversary" | "expiry" | "other";

export interface ReminderToggles { twoWeeks: boolean; twoDays: boolean; onDay: boolean }

export interface ImportantDate {
  id: string;
  name: string;
  kind: DateKind;
  month: number;
  day: number;
  /** Birth or start year, for "Turns 31" / "3 years"; null when unknown. */
  year: number | null;
  note: string;
  giftIdeas: string[];
  reminders: ReminderToggles;
}

const DAY_MS = 86_400_000;
const toUtc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

export function todayLocal(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function onYear(year: number, month: number, day: number): string {
  const safeDay = month === 2 && day === 29 && !isLeap(year) ? 28 : day;
  return `${year}-${String(month).padStart(2, "0")}-${String(safeDay).padStart(2, "0")}`;
}

/** The next occurrence on or after today. 29 Feb falls on 28 Feb in common years. */
export function nextOccurrence(month: number, day: number, today: string): string {
  const year = Number(today.slice(0, 4));
  const thisYear = onYear(year, month, day);
  return thisYear >= today ? thisYear : onYear(year + 1, month, day);
}

export function daysUntil(day: string, today: string): number {
  return Math.round((toUtc(day) - toUtc(today)) / DAY_MS);
}

export function turnsAge(year: number | null, occurrence: string): number | null {
  return year === null ? null : Number(occurrence.slice(0, 4)) - year;
}

/** Offset of `timeZone` from UTC at an instant, in ms. */
function zoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - instant;
}

/** 09:00 local on a calendar day, as a UTC instant, correct on both sides of a DST change. */
export function localNineAm(day: string, timeZone: string): string {
  const wall = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), 9);
  let instant = wall - zoneOffset(wall, timeZone);
  instant = wall - zoneOffset(instant, timeZone);
  return new Date(instant).toISOString();
}

/** Reminder instants for one occurrence: 2 weeks before, 2 days before, on the day — all at 09:00 local. */
export function reminderInstants(occurrence: string, toggles: ReminderToggles, timeZone: string): Array<{ kind: keyof ReminderToggles; at: string }> {
  const plan: Array<[keyof ReminderToggles, number]> = [["twoWeeks", 14], ["twoDays", 2], ["onDay", 0]];
  return plan.filter(([kind]) => toggles[kind])
    .map(([kind, before]) => ({ kind, at: localNineAm(fromUtc(toUtc(occurrence) - before * DAY_MS), timeZone) }));
}
