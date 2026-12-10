import type { SessionStatus } from "./mobile.js";

/**
 * M2.12 Phone offline (`3216:2452`), shared by Native (expo-network) and Web
 * Mobile (navigator.onLine): the screen keeps the last known state, says how
 * old it is, and holds approvals until the phone is back online. Nothing is
 * queued while offline (MB-I4).
 */
export const PHONE_OFFLINE_BANNER = "You're offline · showing last known state";

/** "just now", "2 min ago", "3 h ago"; null when nothing has loaded yet. */
export function updatedAgo(at: number | null, now: number): string | null {
  if (at === null || !Number.isFinite(at)) return null;
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ago`;
}

/** The Studio subtitle and banner while the phone is offline. */
export function phoneOfflineView(lastUpdateAt: number | null, now: number) {
  const ago = updatedAgo(lastUpdateAt, now);
  return { subtitle: ago ? `Offline · last update ${ago}` : "Offline", banner: PHONE_OFFLINE_BANNER };
}

/** A row's detail while offline: approvals wait for the connection; other rows say how old their status is. */
export function offlineRowDetail(session: { status: SessionStatus }, detail: string, lastUpdateAt: number | null, now: number): string {
  if (session.status === "needs_you") return "Approve when you're back online";
  const ago = updatedAgo(lastUpdateAt, now);
  if (!ago) return detail;
  return [detail, `status from ${ago}`].filter(Boolean).join(" · ");
}
