/** Time words for Studio Schedules (Figma 3e.2–3e.4), computed in the person's time zone. */

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" });
    // A handful of zones per session; the cap only guards against misuse.
    if (formatters.size >= 16) formatters.clear();
    formatters.set(timeZone, found);
  }
  return found;
}

interface ZonedParts { dayNumber: number; weekday: number; month: number; day: number; hour: number; clock: string }

function zoned(at: Date, timeZone: string): ZonedParts {
  const parts: Record<string, string> = {};
  for (const part of formatter(timeZone).formatToParts(at)) parts[part.type] = part.value;
  const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day);
  const hour = Number(parts.hour) % 24;
  return {
    dayNumber: Math.round(Date.UTC(year, month - 1, day) / DAY_MS),
    weekday: DAY_INDEX[parts.weekday ?? "Sun"] ?? 0,
    month, day, hour,
    clock: `${String(hour).padStart(2, "0")}:${parts.minute}`,
  };
}

/** Monday-based week start, as a day number. */
const weekStart = (p: ZonedParts) => p.dayNumber - ((p.weekday + 6) % 7);

/** "Today 09:00", "Tomorrow 07:30", "Tonight 02:00", "Yesterday 09:00", "Mon 09:00", "Last Fri", "20 Nov". */
export function whenLabel(iso: string, now: Date, timeZone: string): string {
  const at = zoned(new Date(iso), timeZone), today = zoned(now, timeZone);
  const diff = at.dayNumber - today.dayNumber;
  if (diff === 0) return `Today ${at.clock}`;
  if (diff === 1) return `${at.hour < 6 ? "Tonight" : "Tomorrow"} ${at.clock}`;
  if (diff === -1) return `Yesterday ${at.clock}`;
  if (diff > 1 && diff < 7) return `${SHORT_DAYS[at.weekday]} ${at.clock}`;
  if (diff < 0 && weekStart(at) === weekStart(today)) return `${SHORT_DAYS[at.weekday]} ${at.clock}`;
  if (diff < 0 && weekStart(at) === weekStart(today) - 7) return `Last ${SHORT_DAYS[at.weekday]}`;
  return `${at.day} ${MONTHS[at.month - 1]}`;
}

/** "40s", "3m", "3m 02s", "1h 2m". */
export function durationLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60), rest = seconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60), mins = minutes % 60;
    return mins ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return rest ? `${minutes}m ${String(rest).padStart(2, "0")}s` : `${minutes}m`;
}

/** Days (0 = Sunday) and "HH:MM" as the shared cron's five fields. */
export function cronForDays(days: readonly number[], clock: string): string {
  const [hour = "0", minute = "0"] = clock.split(":");
  const unique = [...new Set(days)].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
  const weekday = unique.length === 7 ? "*" : unique.join(",") === "1,2,3,4,5" ? "1-5" : unique.join(",");
  return `${Number(minute)} ${Number(hour)} * * ${weekday}`;
}

/** "Thu, Fri, Mon 09:00": the next three runs, skipping today's slot once it has passed. */
export function nextRunsPreview(days: readonly number[], clock: string, now: Date, timeZone: string, count = 3): string {
  if (days.length === 0) return "";
  const today = zoned(now, timeZone);
  const wanted = new Set(days);
  const picked: string[] = [];
  for (let offset = 0; offset < 14 && picked.length < count; offset += 1) {
    const weekday = (today.weekday + offset) % 7;
    if (!wanted.has(weekday)) continue;
    if (offset === 0 && clock <= today.clock) continue;
    picked.push(SHORT_DAYS[weekday]!);
  }
  return `${picked.join(", ")} ${clock}`;
}

/** The UTC instant of `dayNumber` at `hour:minute` wall time in `timeZone` (two passes settle DST). */
function zonedInstant(dayNumber: number, hour: number, minute: number, timeZone: string): number {
  const wall = dayNumber * DAY_MS + (hour * 60 + minute) * 60_000;
  let guess = wall;
  for (let pass = 0; pass < 2; pass += 1) {
    const seen = zoned(new Date(guess), timeZone);
    const seenWall = seen.dayNumber * DAY_MS + (seen.hour * 60 + Number(seen.clock.slice(3))) * 60_000;
    guess += wall - seenWall;
  }
  return guess;
}

/**
 * The next run of a "minute hour * * days" cron in its zone, as an ISO instant, for the Next column (3e.2).
 * Other shapes (steps, day-of-month) return null rather than a guess.
 */
export function nextCronOccurrence(expr: string, timeZone: string, now: Date): string | null {
  const [minute, hour, dayOfMonth, month, weekday] = expr.trim().split(/\s+/);
  if (dayOfMonth !== "*" || month !== "*" || !/^\d{1,2}$/.test(minute ?? "") || !/^\d{1,2}$/.test(hour ?? "")) return null;
  const days = weekday === "*" ? [0, 1, 2, 3, 4, 5, 6]
    : weekday === "1-5" ? [1, 2, 3, 4, 5]
      : /^[0-6](,[0-6])*$/.test(weekday ?? "") ? weekday!.split(",").map(Number) : null;
  if (!days) return null;
  const wanted = new Set(days);
  const today = zoned(now, timeZone);
  for (let offset = 0; offset < 8; offset += 1) {
    if (!wanted.has((today.weekday + offset) % 7)) continue;
    const at = zonedInstant(today.dayNumber + offset, Number(hour), Number(minute), timeZone);
    if (at > now.getTime()) return new Date(at).toISOString();
  }
  return null;
}
