// herdr-core tabs are never count-capped (spec 2772 E4); new herdr tabs are
// rate-limited instead. This limit sits in TerminalRuntime.createTab, so every
// launch path is bound, not only the canonical tab route: agent runs, canvas,
// project tasks and chat sessions call createTab directly. The runtime serves
// one computer, so a runtime-wide window is the owner's window. The route's
// per-owner limiter still answers first with 429 for ordinary tab opens.
import { z } from "zod/v4";

export interface TabCreateRate {
  maxAttempts: number;
  windowMs: number;
}

/** Matches the gateway's SHELL_SESSION_CREATE_RATE_LIMIT budget. */
export const DEFAULT_HERDR_TAB_CREATE_RATE: TabCreateRate = { maxAttempts: 120, windowMs: 60_000 };

const TabCreateRateSchema = z.object({
  maxAttempts: z.number().int().min(1).max(10_000),
  windowMs: z.number().int().min(1).max(60 * 60_000),
});

/** Sliding window; holds at most `maxAttempts` timestamps. */
export class TabCreateRateLimiter {
  private readonly rate: TabCreateRate;
  private readonly attempts: number[] = [];

  constructor(rate: TabCreateRate = DEFAULT_HERDR_TAB_CREATE_RATE) {
    this.rate = TabCreateRateSchema.parse(rate);
  }

  /**
   * Records an attempt at `now` when it is within the window's budget and
   * returns 0; otherwise returns the milliseconds until the next one fits.
   */
  acquire(now: number): number {
    while (this.attempts.length > 0 && now - this.attempts[0]! >= this.rate.windowMs) this.attempts.shift();
    if (this.attempts.length >= this.rate.maxAttempts) return Math.max(1, this.attempts[0]! + this.rate.windowMs - now);
    this.attempts.push(now);
    return 0;
  }
}
