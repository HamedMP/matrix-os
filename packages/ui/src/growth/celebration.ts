import { HARNESS_LABELS, type MilestoneEvent } from "@matrix-os/contracts/growth";

/**
 * 81.5 derivation (spec 2793 R-ACT-4). Shown only for a platform-confirmed
 * activation; never for a later completion or an unconfirmed one. The cost
 * clause is omitted until settled funded spend in the run window is known.
 * swarm-stub: moves to `@matrix-os/client` derivations with WS-2.
 */
export interface CelebrationView {
  title: string;
  line: string;
  harnessLabel: string;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, seconds)} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 6) / 10;
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

export function deriveCelebration(event: MilestoneEvent | null): CelebrationView | null {
  if (!event || !event.activated || !event.firstTime) return null;
  const harnessLabel = HARNESS_LABELS[event.harness ?? "other"];
  const duration = event.durationSeconds === undefined ? "" : ` in ${formatDuration(event.durationSeconds)}`;
  return {
    title: "Your agent finished its first task",
    line: `${harnessLabel} finished a task${duration}.`,
    harnessLabel,
  };
}
