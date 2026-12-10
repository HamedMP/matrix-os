// Status words and ages for address chips and hover cards (spec 2772 S3, Liveness).
import type { TerminalDirectoryStatus } from "@matrix-os/contracts/terminal-search";

export const STALE_STATUS_MS = 10_000;

const LABELS: Record<TerminalDirectoryStatus, string> = {
  running: "running",
  idle: "idle",
  working: "working",
  blocked: "needs you",
  done: "done",
  error: "error",
  exited: "ended",
};

export function terminalStatusLabel(status: TerminalDirectoryStatus): string {
  return LABELS[status];
}

/** `4m`, `2h`, `3d`; under a minute reads `now`. */
export function compactAge(fromIso: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(fromIso));
  if (!Number.isFinite(ms) || ms < 60_000) return "now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function isStatusStale(statusAt: string, now: number): boolean {
  return now - Date.parse(statusAt) > STALE_STATUS_MS;
}

/** The last two folder parts, for display. */
export function shortFolder(cwd: string): string {
  const parts = cwd.replace(/^~(?:\/|$)/, "").split("/").filter(Boolean);
  if (parts.length === 0) return "~";
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : `~/${parts.join("/")}`;
}
