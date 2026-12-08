/**
 * Spec 2795 R-W6: quiet hours (default 22:00-08:00 in the owner's time zone) defer a ping to the end of the
 * window. A window may cross midnight. An unknown time zone reads as UTC.
 */
export function localMinutes(at: Date, timezone: string): number {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  } catch (error: unknown) {
    if (!(error instanceof RangeError)) throw error;
    parts = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  }
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return value("hour") * 60 + value("minute");
}

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** The instant quiet hours end, or null when `at` is outside them. */
export function quietUntil(at: Date, prefs: { quietStart: string; quietEnd: string; timezone: string }): Date | null {
  const start = minutes(prefs.quietStart), end = minutes(prefs.quietEnd);
  if (start === end) return null;
  const now = localMinutes(at, prefs.timezone);
  const inside = start < end ? now >= start && now < end : now >= start || now < end;
  if (!inside) return null;
  const wait = (end - now + 1_440) % 1_440;
  return new Date(Math.floor(at.getTime() / 60_000) * 60_000 + wait * 60_000);
}
