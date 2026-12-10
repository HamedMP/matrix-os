/** Time words for Schedules (Figma 3e.2-3e.4), computed in a schedule's own time zone. */
import type { CronScheduleInput } from "./cron-api";

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DAY_PLURAL = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"] as const;
const DAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" });
    if (formatters.size >= 16) formatters.clear();
    formatters.set(timeZone, found);
  }
  return found;
}

export function validZone(zone: string): boolean {
  try {
    formatter(zone);
    return true;
  } catch (error: unknown) {
    // Intl rejects an unknown time zone with a RangeError; anything else is a real fault.
    if (error instanceof RangeError) return false;
    throw error;
  }
}

interface ZonedParts { dayNumber: number; weekday: number; month: number; day: number; hour: number; minute: number; clock: string }

function zoned(at: Date, timeZone: string): ZonedParts {
  const parts: Record<string, string> = {};
  for (const part of formatter(timeZone).formatToParts(at)) parts[part.type] = part.value;
  const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day);
  const hour = Number(parts.hour) % 24, minute = Number(parts.minute);
  return {
    dayNumber: Math.round(Date.UTC(year, month - 1, day) / DAY_MS),
    weekday: DAY_INDEX[parts.weekday ?? "Sun"] ?? 0,
    month, day, hour, minute,
    clock: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}

const weekStart = (p: ZonedParts) => p.dayNumber - ((p.weekday + 6) % 7);

/** "Today 09:00", "Tomorrow 07:30", "Tonight 02:00", "Yesterday 09:00", "Mon 09:00", "Last Fri", "20 Nov". */
export function whenLabel(iso: string, now: Date, timeZone: string): string {
  const at = zoned(new Date(iso), timeZone), today = zoned(now, timeZone);
  const diff = at.dayNumber - today.dayNumber;
  if (diff === 0) return `${at.hour >= 20 && new Date(iso) > now ? "Tonight" : "Today"} ${at.clock}`;
  if (diff === 1) return `${at.hour < 6 ? "Tonight" : "Tomorrow"} ${at.clock}`;
  if (diff === -1) return `Yesterday ${at.clock}`;
  if (diff > 1 && diff < 7) return `${SHORT_DAYS[at.weekday]} ${at.clock}`;
  if (diff < 0 && weekStart(at) === weekStart(today)) return `${SHORT_DAYS[at.weekday]} ${at.clock}`;
  if (diff < 0 && weekStart(at) === weekStart(today) - 7) return `Last ${SHORT_DAYS[at.weekday]}`;
  return `${at.day} ${MONTHS[at.month - 1]}`;
}

/** Days (0 = Sunday) and "HH:MM" as five cron fields. */
export function cronForDays(days: readonly number[], clock: string): string {
  const [hour = "0", minute = "0"] = clock.split(":");
  const unique = [...new Set(days)].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
  const weekday = unique.length === 7 ? "*" : unique.join(",") === "1,2,3,4,5" ? "1-5" : unique.join(",");
  return `${Number(minute)} ${Number(hour)} * * ${weekday}`;
}

function parseDays(field: string | undefined): number[] | null {
  if (field === "*") return [0, 1, 2, 3, 4, 5, 6];
  if (field === "1-5") return [1, 2, 3, 4, 5];
  if (field && /^[0-6](,[0-6])*$/.test(field)) return field.split(",").map(Number);
  return null;
}

/** "m h * * days" crons only; anything else returns null (shown as "Custom", never guessed). */
export function simpleCron(expr: string): { days: number[]; hour: number; minute: number } | null {
  const [minute, hour, dayOfMonth, month, weekday] = expr.trim().split(/\s+/);
  if (dayOfMonth !== "*" || month !== "*" || !/^\d{1,2}$/.test(minute ?? "") || !/^\d{1,2}$/.test(hour ?? "")) return null;
  const days = parseDays(weekday);
  if (!days || Number(hour) > 23 || Number(minute) > 59) return null;
  return { days, hour: Number(hour), minute: Number(minute) };
}

/** The UTC instant of `dayNumber` at `hour:minute` wall time in `timeZone` (two passes settle DST). */
function zonedInstant(dayNumber: number, hour: number, minute: number, timeZone: string): number {
  const wall = dayNumber * DAY_MS + (hour * 60 + minute) * 60_000;
  let guess = wall;
  for (let pass = 0; pass < 2; pass += 1) {
    const seen = zoned(new Date(guess), timeZone);
    guess += wall - (seen.dayNumber * DAY_MS + (seen.hour * 60 + seen.minute) * 60_000);
  }
  return guess;
}

/** The next run of a simple cron in its zone, as an ISO instant. */
export function nextCronOccurrence(expr: string, timeZone: string, now: Date): string | null {
  const simple = simpleCron(expr);
  if (!simple) return null;
  const wanted = new Set(simple.days);
  const today = zoned(now, timeZone);
  for (let offset = 0; offset < 8; offset += 1) {
    if (!wanted.has((today.weekday + offset) % 7)) continue;
    const at = zonedInstant(today.dayNumber + offset, simple.hour, simple.minute, timeZone);
    if (at > now.getTime()) return new Date(at).toISOString();
  }
  return null;
}

/** The next `count` runs: "Tue, Wed, Thu 09:00". */
export function nextRunsPreview(expr: string, timeZone: string, now: Date, count = 3): string {
  const simple = simpleCron(expr);
  if (!simple) return "";
  const picked: string[] = [];
  let cursor = now;
  for (let i = 0; i < count; i += 1) {
    const next = nextCronOccurrence(expr, timeZone, cursor);
    if (!next) break;
    picked.push(SHORT_DAYS[zoned(new Date(next), timeZone).weekday]!);
    cursor = new Date(new Date(next).getTime() + 60_000);
  }
  const clock = `${String(simple.hour).padStart(2, "0")}:${String(simple.minute).padStart(2, "0")}`;
  return picked.length ? `${picked.join(", ")} ${clock}` : "";
}

function every(ms: number): string {
  const unit = ms % DAY_MS === 0 ? ["day", ms / DAY_MS] as const : ms % 3_600_000 === 0 ? ["hour", ms / 3_600_000] as const : ["minute", Math.round(ms / 60_000)] as const;
  return unit[1] === 1 ? `Every ${unit[0]}` : `Every ${unit[1]} ${unit[0]}s`;
}

/** "Weekdays 09:00", "Every day 07:30", "Fridays 15:00", "Every hour", "Once, 12 Dec 09:00", "Custom". */
export function describeSchedule(schedule: CronScheduleInput, timeZone: string): string {
  if (schedule.type === "interval") return every(schedule.intervalMs);
  if (schedule.type === "once") {
    const at = zoned(new Date(schedule.at), timeZone);
    return Number.isNaN(new Date(schedule.at).getTime()) ? "Once" : `Once, ${at.day} ${MONTHS[at.month - 1]} ${at.clock}`;
  }
  const simple = simpleCron(schedule.cron);
  if (!simple) return "Custom";
  const clock = `${String(simple.hour).padStart(2, "0")}:${String(simple.minute).padStart(2, "0")}`;
  const key = simple.days.join(",");
  const when = key === "0,1,2,3,4,5,6" ? "Every day" : key === "1,2,3,4,5" ? "Weekdays" : simple.days.length === 1 ? DAY_PLURAL[simple.days[0]!] : simple.days.map((d) => SHORT_DAYS[d]).join(", ");
  return `${when} ${clock}`;
}

/** The next run of any schedule, or null when it never runs again (or is paused). */
export function nextRun(schedule: CronScheduleInput, timeZone: string, now: Date, lastRunAt: string | undefined, createdAt: string): string | null {
  if (schedule.type === "cron") return nextCronOccurrence(schedule.cron, timeZone, now);
  if (schedule.type === "once") return new Date(schedule.at).getTime() > now.getTime() ? schedule.at : null;
  const anchor = new Date(lastRunAt ?? createdAt).getTime();
  if (!Number.isFinite(anchor)) return null;
  const steps = Math.max(1, Math.ceil((now.getTime() - anchor) / schedule.intervalMs));
  return new Date(anchor + steps * schedule.intervalMs).toISOString();
}
