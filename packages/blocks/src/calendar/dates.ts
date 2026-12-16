/**
 * Calendar arithmetic. Bound dates are placed in the owner's time zone through
 * the same format pipe the gateway uses; grid days are plain `yyyy-MM-dd` keys,
 * so no device clock or local zone leaks into what is drawn.
 */
import { formatValue } from "../format.js";

export interface Zone {
  locale: string;
  timeZone: string;
}

const KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/** The `yyyy-MM-dd` day of a bound date in the owner's time zone, or null. */
export function dayOf(value: unknown, zone: Zone): string | null {
  const key = formatValue(value, "date:yyyy-MM-dd", zone);
  return KEY.test(key) ? key : null;
}

/** Minutes after midnight in the owner's time zone, or null. */
export function minutesOf(value: unknown, zone: Zone): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(formatValue(value, "date:HH:mm", zone));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function utc(key: string): number {
  const [, year, month, day] = KEY.exec(key) ?? [];
  return Date.UTC(Number(year), Number(month) - 1, Number(day));
}

function keyOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

export function addDays(key: string, days: number): string {
  return keyOf(utc(key) + days * DAY_MS);
}

/** Monday of the key's week. */
export function weekStart(key: string): string {
  const weekday = (new Date(utc(key)).getUTCDay() + 6) % 7;
  return addDays(key, -weekday);
}

/** First day of the month `offset` months from the key's month. */
export function monthStart(key: string, offset: number): string {
  const date = new Date(utc(key));
  return keyOf(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
}

export interface GridCell {
  key: string;
  /** Null for the padding before the first and after the last day. */
  day: string | null;
}

/** The month's days in Monday-first weeks of seven cells. */
export function monthGrid(start: string): GridCell[][] {
  const first = new Date(utc(start));
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;
  const cells: GridCell[] = Array.from({ length: lead }, (_, index) => ({ key: `lead-${index + 1}`, day: null }));
  for (let day = 0; day < days; day += 1) {
    const key = addDays(start, day);
    cells.push({ key, day: key });
  }
  while (cells.length % 7 !== 0) cells.push({ key: `trail-${cells.length}`, day: null });
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

export const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

function intl(zone: Zone, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(zone.locale, { ...options, timeZone: "UTC" });
}

export function monthTitle(start: string, zone: Zone): string {
  return intl(zone, { month: "long", year: "numeric" }).format(utc(start));
}

export function longDay(key: string, zone: Zone): string {
  return intl(zone, { month: "long", day: "numeric", year: "numeric" }).format(utc(key));
}

/** Weekday and day of month, such as "Mon 14", whatever order the locale prefers for full dates. */
export function shortDay(key: string, zone: Zone): string {
  const parts = intl(zone, { weekday: "short", day: "numeric" }).formatToParts(utc(key));
  const weekday = parts.find((part) => part.type === "weekday")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return `${weekday} ${day}`.trim();
}

/** Narrow weekday letters, Monday first. */
export function weekdayLetters(zone: Zone): string[] {
  const monday = utc("2024-01-01");
  const format = intl(zone, { weekday: "narrow" });
  return Array.from({ length: 7 }, (_, index) => format.format(monday + index * DAY_MS));
}

export function dayNumber(key: string): number {
  return new Date(utc(key)).getUTCDate();
}
