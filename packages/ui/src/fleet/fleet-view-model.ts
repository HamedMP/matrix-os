/**
 * Fleet view derivation (spec 2789 R-45, frame 23.5). Cards never claim health over an
 * empty fleet; a stream that stops answering shows Reconnecting after 800 ms and Offline
 * after 5 s (quality bar §8 coyote time).
 */
import type { FleetComputerRow, FleetView } from "@matrix-os/contracts";

export const RECONNECTING_AFTER_MS = 800;
export const OFFLINE_AFTER_MS = 5_000;

export type FleetConnection = "live" | "reconnecting" | "offline";

export function fleetConnection(lastSuccessAt: number | null, failingSince: number | null, now: number): FleetConnection {
  if (failingSince === null) return "live";
  const failingFor = now - failingSince;
  if (failingFor >= OFFLINE_AFTER_MS) return "offline";
  // Before the first success there is nothing live to keep showing, so say we are trying.
  if (failingFor >= RECONNECTING_AFTER_MS || lastSuccessAt === null) return "reconnecting";
  return "live";
}

export interface FleetCard { label: string; value: string; detail: string; tone?: "warning" }

export function fleetCards(view: FleetView): FleetCard[] {
  const { summary } = view;
  const healthDetail = summary.computers === 0
    ? summary.waiting > 0 ? `${summary.waiting} waiting to be created` : "No computers yet"
    : [`${summary.healthy} healthy`, ...(summary.offline > 0 ? [`${summary.offline} offline`] : [])].join(" · ");
  return [
    { label: "Computers", value: String(summary.computers), detail: healthDetail },
    summary.version
      ? { label: "Versions", value: summary.version.current, detail: summary.version.other > 0 ? `${summary.version.onCurrent} on it · ${summary.version.other} on others` : "All on one version" }
      : { label: "Versions", value: "—", detail: "No computers report a version yet" },
    { label: "Needs you", value: String(summary.needsYou), detail: summary.needsYou > 0 ? [summary.failed > 0 ? `${summary.failed} failed to create` : null, summary.offline > 0 ? `${summary.offline} offline` : null].filter(Boolean).join(" · ") : "Nothing waiting on you", ...(summary.needsYou > 0 ? { tone: "warning" as const } : {}) },
  ];
}

const STATUS_LABEL: Record<FleetComputerRow["status"], string> = {
  healthy: "Healthy", updating: "Updating", offline: "Offline", waiting: "Waiting to be created", creating: "Creating", failed: "Failed to create",
};

export function statusLabel(status: FleetComputerRow["status"]): string {
  return STATUS_LABEL[status];
}

export function lastSeenLabel(iso: string | null, now: number): string {
  if (!iso) return "—";
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (Number.isNaN(minutes)) return "—";
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
