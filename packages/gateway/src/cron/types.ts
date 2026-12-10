import type { ChannelId } from "../channels/types.js";

export type CronSchedule =
  /** `timezone` is an IANA zone the expression runs in; absent means the server's zone. */
  | { type: "cron"; cron: string; timezone?: string }
  | { type: "interval"; intervalMs: number }
  | { type: "once"; at: string };

export interface CronTarget {
  channel?: ChannelId;
  chatId?: string;
}

/** What Studio shows a schedule runs as (spec 2796). Display only: every agent run uses the Matrix agent today. */
export interface CronRunAs {
  kind: "agent" | "rabbit" | "shell";
  label: string;
  project: string | null;
}

export interface CronJob {
  id: string;
  name: string;
  message: string;
  schedule: CronSchedule;
  /** The channel a reminder goes to. A job without one runs its message through the Matrix agent. */
  target?: CronTarget;
  /** Notify the owner when an agent run fails. Absent (jobs saved before it existed) reads as on. */
  notify?: boolean;
  runAs?: CronRunAs;
  createdAt: string;
  /** ISO time the most recent run started; absent until the job first runs. */
  lastRunAt?: string;
  /** A paused job stays listed but is never scheduled or caught up. */
  paused?: boolean;
  /** ISO time the job was last resumed; occurrences before it are never caught up. */
  resumedAt?: string;
}

export const CRON_TIMEZONE_MAX_LENGTH = 64;

/** True when `timeZone` is an IANA zone this runtime knows. */
export function isValidCronTimezone(timeZone: string): boolean {
  if (timeZone.length === 0 || timeZone.length > CRON_TIMEZONE_MAX_LENGTH) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch (err: unknown) {
    if (err instanceof RangeError) return false;
    throw err;
  }
}
