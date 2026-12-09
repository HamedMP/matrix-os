import type { RabbitRun } from "@matrix-os/contracts/rabbits";

const DAY_MS = 86_400_000;

/** 3d.3 "Started": "Today 08:30", a weekday within the last week ("Mon 08:30"), else the date ("Dec 1 08:30"). */
export function runStarted(at: string, now: Date): string {
  const start = new Date(at);
  const time = start.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (start.getTime() >= midnight) return `Today ${time}`;
  if (start.getTime() >= midnight - 6 * DAY_MS) return `${start.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  return `${start.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

/** 3d.3 "Took": "22s", "2m 10s", "1h 5m"; an em dash while it has not run. */
export function runTook(ms: number | null): string {
  if (ms === null) return "—";
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The row's dot: done, failed, or waiting on someone. */
export function runTone(run: RabbitRun): "ok" | "failed" | "waiting" | "quiet" {
  if (run.pendingApproval || run.status === "waiting_person" || run.status === "blocked") return "waiting";
  if (run.status === "failed") return "failed";
  if (run.status === "completed") return "ok";
  return "quiet";
}
