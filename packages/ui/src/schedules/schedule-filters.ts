import type { Schedule, ScheduleRun } from "@matrix-os/contracts/schedules";

export type ScheduleFilter = "all" | "on" | "paused" | "failed";
export const SCHEDULE_FILTERS: { id: ScheduleFilter; label: string }[] = [
  { id: "all", label: "All schedules" }, { id: "on", label: "On" }, { id: "paused", label: "Paused" }, { id: "failed", label: "Last run failed" },
];

const matches = (name: string, query: string) => {
  const needle = query.trim().toLowerCase();
  return !needle || name.toLowerCase().includes(needle);
};

/** Schedules tab: name search plus On / Paused / Last run failed. */
export function filterSchedules(items: readonly Schedule[], query: string, filter: ScheduleFilter): Schedule[] {
  return items.filter((s) => matches(s.name, query) && (
    filter === "all"
    || (filter === "on" && s.enabled)
    || (filter === "paused" && !s.enabled)
    || (filter === "failed" && s.lastRun?.status === "failed")));
}

/** Runs tab: the same search and filter, judged by each run's schedule. */
export function filterRuns(runs: readonly ScheduleRun[], schedules: readonly Schedule[], query: string, filter: ScheduleFilter): ScheduleRun[] {
  const enabled = new Map(schedules.map((s) => [s.id, s.enabled]));
  return runs.filter((r) => matches(r.scheduleName, query) && (
    filter === "all"
    || (filter === "failed" && r.status === "failed")
    || (filter === "on" && enabled.get(r.scheduleId) === true)
    || (filter === "paused" && enabled.get(r.scheduleId) === false)));
}
