import { z } from "zod/v4";
import { RabbitIdSchema } from "#rabbits/ids";

/** R.7: one block on the day timeline (a routine firing at a time on that day). */
export const RabbitRoutineBlockSchema = z.object({
  rabbitId: RabbitIdSchema,
  routineId: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  at: z.iso.datetime({ offset: true }),
  /** Paused routines still show, receded. */
  active: z.boolean(),
}).strict();
export type RabbitRoutineBlock = z.infer<typeof RabbitRoutineBlockSchema>;
export const RabbitRoutineDayQuerySchema = z.object({
  date: z.iso.date(),
  tz: z.string().min(1).max(80).refine((value) => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch (error: unknown) { if (error instanceof RangeError) return false; throw error; }
  }),
}).strict();
/** A routine that fires more often than the day timeline draws: shown once, with its count. */
export const RabbitRoutineSummarySchema = z.object({
  rabbitId: RabbitIdSchema,
  routineId: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  fires: z.number().int().min(0).max(100_000),
  active: z.boolean(),
}).strict();
export type RabbitRoutineSummary = z.infer<typeof RabbitRoutineSummarySchema>;
export const RabbitRoutineDayResponseSchema = z.object({
  date: z.iso.date(), tz: z.string(),
  blocks: z.array(RabbitRoutineBlockSchema).max(20_000),
  /** Routines with more than the per-routine block cap today; their blocks are omitted. */
  frequent: z.array(RabbitRoutineSummarySchema).max(64).default([]),
}).strict();

function field(spec: string, min: number, max: number): Set<number> | null {
  const values = new Set<number>();
  for (const part of spec.split(",")) {
    const [range, stepText] = part.split("/") as [string, string | undefined];
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) return null;
    let low = min;
    let high = max;
    if (range !== "*") {
      const [a, b] = range.split("-");
      low = Number(a);
      high = b === undefined ? (stepText === undefined ? low : max) : Number(b);
      // The scheduler (node-cron) runs a reversed range like `17-9` as `9-17`, so the timeline must too.
      if (b !== undefined && low > high) [low, high] = [high, low];
    }
    if (!Number.isInteger(low) || !Number.isInteger(high) || low < min || high > max || low > high) return null;
    for (let value = low; value <= high; value += step) values.add(value);
  }
  return values;
}

const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const WEEKDAY_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
/** Like the scheduler (node-cron): month and weekday names, any case, stand for their numbers. */
function denamed(spec: string, names: readonly string[], first: number): string {
  return spec.replace(/[A-Za-z]+/g, (word) => {
    const index = names.indexOf(word.toUpperCase());
    return index < 0 ? word : String(index + first);
  });
}

/** Parses a 5-field cron expression (minute hour day-of-month month day-of-week). Null when invalid. */
export function parseCron(expr: string) {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, dom, month, dow] = [field(parts[0]!, 0, 59), field(parts[1]!, 0, 23), field(parts[2]!, 1, 31),
    field(denamed(parts[3]!, MONTH_NAMES, 1), 1, 12), field(denamed(parts[4]!, WEEKDAY_NAMES, 0), 0, 7)];
  if (!minute || !hour || !dom || !month || !dow) return null;
  if (dow.has(7)) dow.add(0);
  return { minute, hour, dom, month, dow };
}

function zonedFormatter(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", weekday: "short" });
}

function zonedParts(at: Date, format: Intl.DateTimeFormat) {
  const parts = Object.fromEntries(format.formatToParts(at).map((part) => [part.type, part.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday!);
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), weekday };
}

/** Every time a cron expression fires on `date` in `tz` (minute resolution, DST-safe by scanning UTC minutes). */
export function cronFiresOn(expr: string, date: string, tz: string): Date[] {
  const cron = parseCron(expr);
  if (!cron) return [];
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const fires: Date[] = [];
  const format = zonedFormatter(tz);
  // Scan a window wide enough for any offset, one formatter call per UTC quarter hour: every
  // zone changes its offset on a quarter-hour boundary (Lord Howe shifts by 30 minutes at :30),
  // so the minutes inside a quarter hour follow arithmetically.
  const QUARTER = 15 * 60_000;
  const start = Date.UTC(year, month - 1, day) - 14 * 3_600_000;
  for (let quarterStart = start; quarterStart < start + 52 * 3_600_000; quarterStart += QUARTER) {
    const base = zonedParts(new Date(quarterStart), format);
    if (base.year !== year || base.month !== month || Math.abs(base.day - day) > 1) continue;
    for (let offset = 0; offset < 15; offset += 1) {
      const minuteOfDay = base.hour * 60 + base.minute + offset;
      const local = minuteOfDay >= 1440 ? zonedParts(new Date(quarterStart + offset * 60_000), format)
        : { ...base, hour: Math.floor(minuteOfDay / 60), minute: minuteOfDay % 60 };
      if (local.year !== year || local.month !== month || local.day !== day) continue;
      if (!cron.minute.has(local.minute) || !cron.hour.has(local.hour) || !cron.month.has(local.month)) continue;
      // Same rule as the scheduler (node-cron): day-of-month AND day-of-week must both match.
      if (cron.dom.has(local.day) && cron.dow.has(local.weekday)) fires.push(new Date(quarterStart + offset * 60_000));
    }
  }
  return fires;
}

const WEEKDAY: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
export class RruleUnsupportedError extends Error {
  constructor() {
    super("This schedule can't repeat that way yet");
    this.name = "RruleUnsupportedError";
  }
}

/**
 * FR-21: RRULE input for the subset that compiles to 5-field cron + tz.
 * Supported: MINUTELY/HOURLY with an INTERVAL that divides the hour/day,
 * DAILY, WEEKLY with BYDAY, MONTHLY with one BYMONTHDAY, each with
 * BYHOUR/BYMINUTE. Anything else throws RruleUnsupportedError.
 */
export function compileRruleSubset(rrule: string): string {
  const rules = new Map<string, string>();
  // Empty segments ("FREQ=DAILY;;BYHOUR=9") are refused, not skipped; a single trailing ";" is tolerated.
  const segments = rrule.replace(/^RRULE:/i, "").replace(/;$/, "").split(";");
  if (segments.some((segment) => segment === "")) throw new RruleUnsupportedError();
  for (const part of segments) {
    // Exactly one "=" per part: "BYHOUR=8=9" is refused, never read as BYHOUR=8.
    const pieces = part.split("=");
    if (pieces.length !== 2) throw new RruleUnsupportedError();
    const [key, value] = pieces as [string, string];
    if (!key || !value || rules.has(key.toUpperCase())) throw new RruleUnsupportedError();
    rules.set(key.toUpperCase(), value.toUpperCase());
  }
  const allowed = new Set(["FREQ", "INTERVAL", "BYDAY", "BYHOUR", "BYMINUTE", "BYMONTHDAY", "WKST"]);
  if ([...rules.keys()].some((key) => !allowed.has(key))) throw new RruleUnsupportedError();
  // WKST does not change any schedule this subset compiles, but an invalid value is still refused, not ignored.
  if (rules.has("WKST") && !(rules.get("WKST")! in WEEKDAY)) throw new RruleUnsupportedError();
  // Decimal digits only: "0x2" or "2e0" are refused, never coerced by Number().
  const intervalText = rules.get("INTERVAL") ?? "1";
  if (!/^\d{1,3}$/.test(intervalText)) throw new RruleUnsupportedError();
  const interval = Number(intervalText);
  const freq = rules.get("FREQ");
  const minute = rules.get("BYMINUTE") ?? "0";
  const hour = rules.get("BYHOUR") ?? "0";
  // Strict: digits separated by single commas (no empty entries), each within [min, max]; never coerced.
  const list = (value: string, max: number, min = 0) => {
    if (!/^\d{1,2}(,\d{1,2})*$/.test(value)) throw new RruleUnsupportedError();
    const values = value.split(",").map(Number);
    if (values.some((entry) => entry < min || entry > max)) throw new RruleUnsupportedError();
    return values.join(",");
  };
  if (!Number.isInteger(interval) || interval < 1) throw new RruleUnsupportedError();
  // Every part must be honoured by the cron it compiles to; a part the frequency ignores is refused, never dropped.
  if (rules.has("BYMONTHDAY") && freq !== "MONTHLY") throw new RruleUnsupportedError();
  if (rules.has("BYDAY") && freq !== "WEEKLY") throw new RruleUnsupportedError();
  switch (freq) {
    case "MINUTELY":
      if (60 % interval !== 0 || rules.has("BYHOUR") || rules.has("BYMINUTE") || rules.has("BYDAY")) throw new RruleUnsupportedError();
      return `${interval === 1 ? "*" : `*/${interval}`} * * * *`;
    case "HOURLY":
      if (24 % interval !== 0 || rules.has("BYHOUR") || rules.has("BYDAY")) throw new RruleUnsupportedError();
      return `${list(minute, 59)} ${interval === 1 ? "*" : `*/${interval}`} * * *`;
    case "DAILY":
      if (interval !== 1 || rules.has("BYDAY")) throw new RruleUnsupportedError();
      return `${list(minute, 59)} ${list(hour, 23)} * * *`;
    case "WEEKLY": {
      if (interval !== 1) throw new RruleUnsupportedError();
      const byDay = rules.get("BYDAY") ?? "";
      if (!/^[A-Z]{2}(,[A-Z]{2})*$/.test(byDay)) throw new RruleUnsupportedError();
      const days = byDay.split(",");
      if (days.some((day) => !(day in WEEKDAY))) throw new RruleUnsupportedError();
      return `${list(minute, 59)} ${list(hour, 23)} * * ${days.map((day) => WEEKDAY[day]).join(",")}`;
    }
    case "MONTHLY": {
      const monthDay = rules.get("BYMONTHDAY");
      if (interval !== 1 || !monthDay || monthDay.includes(",") || rules.has("BYDAY")) throw new RruleUnsupportedError();
      return `${list(minute, 59)} ${list(hour, 23)} ${list(monthDay, 31, 1)} * *`;
    }
    default:
      throw new RruleUnsupportedError();
  }
}

/** A reusable reader of the local calendar date (YYYY-MM-DD) in one time zone. */
export function localDateIn(tz: string): (at: Date) => string {
  const format = zonedFormatter(tz);
  return (at) => {
    const parts = zonedParts(at, format);
    return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  };
}

/** The local calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function localDate(at: Date, tz: string): string {
  return localDateIn(tz)(at);
}
