import type { ScheduleTrigger } from "@matrix-os/contracts/schedules";

const DAY_PLURAL = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const DAY_ONE = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ONCE_FORMAT = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

type Days = { kind: "every" } | { kind: "weekdays" } | { kind: "one"; day: number } | null;

function parseDays(weekday: string): Days {
  if (weekday === "*") return { kind: "every" };
  if (weekday === "1-5") return { kind: "weekdays" };
  if (/^[0-6]$/.test(weekday)) return { kind: "one", day: Number(weekday) };
  return null;
}

function plural(n: number, unit: string): string {
  return n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
}

function interval(everyMs: number): string {
  if (everyMs % 86_400_000 === 0) return plural(everyMs / 86_400_000, "day");
  if (everyMs % 3_600_000 === 0) return plural(everyMs / 3_600_000, "hour");
  return plural(Math.round(everyMs / 60_000), "minute");
}

/**
 * When a schedule runs, in words. "compact" fits the Studio Schedules table (3e.2: "Weekdays 09:00");
 * "sentence" reads in Simple mode (31.2: "Every Monday at 09:30"). Both read the one shared trigger.
 * Anything this can't phrase safely says "Custom schedule" instead of showing cron syntax.
 */
/** "UTC", "New York": the zone named after the time when it differs from the viewer's. */
function zoneSuffix(tz: string, viewerZone: string | undefined): string {
  if (!viewerZone || tz === viewerZone) return "";
  return ` ${tz === "UTC" || tz === "Etc/UTC" ? "UTC" : (tz.split("/").pop() ?? tz).replaceAll("_", " ")}`;
}

export function describeTrigger(trigger: ScheduleTrigger, style: "compact" | "sentence", viewerZone?: string): string {
  if (trigger.kind === "event") return trigger.description;
  if (trigger.kind === "interval") return interval(trigger.everyMs);
  if (trigger.kind === "once") {
    return `Once, ${ONCE_FORMAT.format(new Date(trigger.at))}`;
  }
  const [minute, hour, dayOfMonth, month, weekday] = trigger.expr.trim().split(/\s+/);
  const days = dayOfMonth === "*" && month === "*" ? parseDays(weekday!) : null;
  if (!days || !/^\d{1,2}$/.test(minute!) || !/^\d{1,2}$/.test(hour!)) return "Custom schedule";
  const clock = `${hour!.padStart(2, "0")}:${minute!.padStart(2, "0")}${zoneSuffix(trigger.tz, viewerZone)}`;
  if (style === "compact") {
    const when = days.kind === "every" ? "Every day" : days.kind === "weekdays" ? "Weekdays" : DAY_PLURAL[days.day];
    return `${when} ${clock}`;
  }
  const when = days.kind === "every" ? "Every day" : days.kind === "weekdays" ? "Every weekday" : `Every ${DAY_ONE[days.day]}`;
  return `${when} at ${clock}`;
}
