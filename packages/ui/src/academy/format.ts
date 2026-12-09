import type { SkillState } from "@matrix-os/contracts/academy";
import type { PillTone } from "../studio/primitives/primitive-model.js";

/** Shared Academy display helpers (no React). */
export const SKILL_TONE: Record<SkillState, PillTone> = { strong: "done", growing: "info", never_tried: "neutral", losing_time: "needs-you" };
export const SKILL_LABEL: Record<SkillState, string> = { strong: "Strong", growing: "Growing", never_tried: "Never tried", losing_time: "Losing time" };

const SHORT_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const LONG_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const WEEKDAY_DATE = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function shortDate(iso: string): string { return SHORT_DATE.format(new Date(iso)); }
export function longDate(iso: string): string { return LONG_DATE.format(new Date(iso)); }
export function weekdayDate(iso: string): string { return WEEKDAY_DATE.format(new Date(iso)); }

/** 48_200_000 → "48.2M". */
export function compactNumber(value: number): string {
  return COMPACT.format(value);
}
