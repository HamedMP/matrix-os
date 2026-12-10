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

export interface CronJob {
  id: string;
  name: string;
  message: string;
  schedule: CronSchedule;
  target?: CronTarget;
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
