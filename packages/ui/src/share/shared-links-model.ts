/**
 * Settings › Shared links derivation (spec 2789 R-27, frame 18.14). Pure: merges the
 * per-source results into one list sorted by expiry (soonest first, never-expiring last),
 * with a header like "4 links · 2 expire today", and "No shared links yet" when empty.
 */
import type { ShareLink } from "@matrix-os/contracts";

export const SHARED_LINKS_PAGE_CAP = 200;

export type SourceResult =
  | { sourceId: string; label: string; status: "ok"; links: ShareLink[]; hasMore: boolean }
  | { sourceId: string; label: string; status: "unavailable" };

export interface SharedLinksView {
  header: string;
  rows: Array<ShareLink & { sourceId: string; expiresLabel: string }>;
  unavailable: string[];
  empty: boolean;
  hasMore: boolean;
}

export function expiresLabel(expiresAt: string | null, now: number): string {
  if (expiresAt === null) return "never";
  const remaining = Date.parse(expiresAt) - now;
  if (Number.isNaN(remaining) || remaining <= 0) return "expired";
  const minutes = Math.round(remaining / 60_000);
  if (minutes < 60) return `in ${Math.max(1, minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

function endOfDay(now: number): number {
  const date = new Date(now);
  date.setHours(23, 59, 59, 999);
  return date.getTime();
}

export function deriveSharedLinks(results: readonly SourceResult[], now: number): SharedLinksView {
  const rows = results.flatMap((result) => result.status === "ok"
    ? result.links.map((link) => ({ ...link, sourceId: result.sourceId, expiresLabel: expiresLabel(link.expiresAt, now) }))
    : []);
  rows.sort((a, b) => (a.expiresAt === null ? Infinity : Date.parse(a.expiresAt)) - (b.expiresAt === null ? Infinity : Date.parse(b.expiresAt)));
  const today = endOfDay(now);
  const expiringToday = rows.filter((row) => row.expiresAt !== null && Date.parse(row.expiresAt) > now && Date.parse(row.expiresAt) <= today).length;
  const unavailable = results.filter((result) => result.status === "unavailable").map((result) => result.label);
  const count = `${rows.length} ${rows.length === 1 ? "link" : "links"}`;
  return {
    header: expiringToday > 0 ? `${count} · ${expiringToday} expire${expiringToday === 1 ? "s" : ""} today` : count,
    rows: rows.slice(0, SHARED_LINKS_PAGE_CAP),
    unavailable,
    empty: rows.length === 0 && unavailable.length === 0,
    hasMore: rows.length > SHARED_LINKS_PAGE_CAP || results.some((result) => result.status === "ok" && result.hasMore),
  };
}
