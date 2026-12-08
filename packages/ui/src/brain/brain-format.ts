/** "just now", "5 min ago", "2h ago", "3d ago", then a date. */
export function formatAgo(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "";
  const delta = nowMs - Date.parse(iso);
  if (!Number.isFinite(delta)) return "";
  if (delta < 60_000) return "just now";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} min ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  if (delta < 7 * 86_400_000) return `${Math.floor(delta / 86_400_000)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** `Projects/Trip to Lisbon.md` → `["Projects", "Trip to Lisbon"]`. */
export function noteBreadcrumb(path: string): string[] {
  const parts = path.split("/");
  const last = parts.length - 1;
  parts[last] = parts[last]!.replace(/\.md$/i, "");
  return parts;
}

export function noteTitle(path: string): string {
  return noteBreadcrumb(path).at(-1) ?? path;
}

/** A YYYY-MM-DD calendar date moved by whole days (DST-safe: computed at UTC noon). */
export function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
