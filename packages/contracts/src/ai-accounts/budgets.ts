import { z } from "zod/v4";

/**
 * Budgets and the month-end forecast (spec 2792 LC-20, Figma 11.3
 * 3096:50786). Caps per owner, project or agent per calendar month; an
 * on-cap action; 80% and 100% threshold events once each per period.
 * Spend is integer micro-USD. Project and agent spend need usage
 * attribution: until it exists their `spentMicroUsd` is null, never 0.
 */
export const BUDGET_SCOPES = ["owner", "project", "agent"] as const;
export const BUDGET_ON_CAP = ["switch", "pause", "ask"] as const;
export const BUDGET_THRESHOLDS = [80, 100] as const;
export const MAX_BUDGETS = 32;

const MicroUsd = z.number().int().min(0).max(1_000_000_000_000);

export const BudgetSchema = z.object({
  scope: z.enum(BUDGET_SCOPES),
  /** "owner" for the owner scope; a project or agent id otherwise. */
  scopeId: z.string().min(1).max(64).regex(/^[A-Za-z0-9._:-]+$/),
  label: z.string().trim().min(1).max(64),
  capMicroUsd: MicroUsd.min(1),
  onCap: z.enum(BUDGET_ON_CAP),
}).strict();
export type Budget = z.infer<typeof BudgetSchema>;

export const BudgetStatusSchema = BudgetSchema.extend({
  spentMicroUsd: MicroUsd.nullable(),
  /** Thresholds reached this period (each fires once). */
  reached: z.array(z.union([z.literal(80), z.literal(100)])).max(2),
}).strict();

export const BudgetsSchema = z.object({
  /** Calendar month in the owner's time zone, "YYYY-MM". */
  period: z.string().regex(/^\d{4}-\d{2}$/),
  budgets: z.array(BudgetStatusSchema).max(MAX_BUDGETS),
  /** Owner spend this month so far; null when usage could not be read. */
  spentMicroUsd: MicroUsd.nullable(),
  /** Linear on the trailing 7 days; null without spend to project from. */
  forecastMicroUsd: MicroUsd.nullable(),
  /** Month-to-date cumulative spend by day, for the chart. */
  daily: z.array(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), cumulativeMicroUsd: MicroUsd }).strict()).max(31),
  revision: z.number().int().min(0),
  observedAt: z.iso.datetime(),
}).strict();
export type Budgets = z.infer<typeof BudgetsSchema>;

export const BudgetsUpdateSchema = z.object({
  budgets: z.array(BudgetSchema).max(MAX_BUDGETS)
    .refine((rows) => new Set(rows.map((row) => `${row.scope}:${row.scopeId}`)).size === rows.length, "duplicate budget")
    .refine((rows) => rows.every((row) => (row.scope === "owner") === (row.scopeId === "owner")), "owner scope id"),
  baseRevision: z.number().int().min(0),
}).strict();
export type BudgetsUpdate = z.infer<typeof BudgetsUpdateSchema>;

/**
 * Month-end forecast: spend so far plus the trailing 7-day daily average
 * times the days left. `daily` holds this month's days up to today, in order.
 * Null when nothing was spent (no "on track" over nothing).
 */
export function forecastMonthEnd(input: {
  daily: ReadonlyArray<{ day: string; microUsd: number }>;
  today: string;
}): { spentMicroUsd: number; forecastMicroUsd: number | null } {
  const spent = input.daily.reduce((sum, day) => sum + day.microUsd, 0);
  if (spent === 0) return { spentMicroUsd: 0, forecastMicroUsd: null };
  const trailing = input.daily.slice(-7);
  const average = trailing.reduce((sum, day) => sum + day.microUsd, 0) / Math.max(1, trailing.length);
  const [year, month, dayOfMonth] = input.today.split("-").map(Number) as [number, number, number];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const daysLeft = Math.max(0, daysInMonth - dayOfMonth);
  return { spentMicroUsd: spent, forecastMicroUsd: Math.round(spent + average * daysLeft) };
}

/** Thresholds a spend has reached against a cap. */
export function reachedThresholds(spentMicroUsd: number | null, capMicroUsd: number): Array<80 | 100> {
  if (spentMicroUsd === null || capMicroUsd <= 0) return [];
  return BUDGET_THRESHOLDS.filter((threshold) => spentMicroUsd * 100 >= capMicroUsd * threshold);
}
