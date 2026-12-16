/**
 * `routines.list` (spec 2797 → Operations to add), backed by the cron service
 * in `cron/`. Rows carry the name, a readable schedule and the last run: never
 * the routine's prompt or where it delivers.
 */
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import type { CronService } from "../../cron/service.js";
import type { CronSchedule } from "../../cron/types.js";
import { OpError, type CallHandler } from "./types.js";

export type RoutinesPort = Pick<CronService, "listJobs">;

const DEFAULT_LIMIT = 100;

function describeSchedule(schedule: CronSchedule): string {
  if (schedule.type === "cron") return `cron ${schedule.cron}`.slice(0, 200);
  if (schedule.type === "once") return `once ${schedule.at}`.slice(0, 200);
  const minutes = Math.round(schedule.intervalMs / 60_000);
  return minutes >= 1 ? `every ${minutes} min` : `every ${Math.max(1, Math.round(schedule.intervalMs / 1_000))} s`;
}

export function routinesOperations(port: RoutinesPort | undefined): Record<string, CallHandler> {
  return {
    "routines.list": {
      kind: "call",
      run: async (input: AppOsInput<"routines.list">) => {
        if (!port) throw new OpError("unavailable");
        return port.listJobs().slice(0, input.limit ?? DEFAULT_LIMIT).map((job) => ({
          id: job.id.slice(0, 128),
          name: job.name.slice(0, 200),
          schedule: describeSchedule(job.schedule),
          lastRunAt: job.lastRunAt ?? "",
          createdAt: job.createdAt,
        }));
      },
    },
  };
}
