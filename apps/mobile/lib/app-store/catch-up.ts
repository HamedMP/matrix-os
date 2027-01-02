/**
 * When Billing reads the plan again after the owner changed something with
 * Apple, counted from that change. The platform learns of a cancel or a plan
 * change only from Apple's notification, tens of seconds later, so one read
 * as Apple's sheet closes is too early. The list ends: nothing polls after it.
 */
const CHECKS_AFTER_MS = [2, 5, 10, 20, 35, 55, 80, 120].map((seconds) => seconds * 1000);

/** Timers fire a little early or late: a check this close counts as done. */
const TIMER_SLACK_MS = 250;

/** Milliseconds until the next check, or false when none is left or nothing changed. */
export function nextCatchUpCheck(changedAt: number | undefined, now: number): number | false {
  if (changedAt === undefined) return false;
  const elapsed = now - changedAt;
  const next = CHECKS_AFTER_MS.find((check) => check - elapsed > TIMER_SLACK_MS);
  return next === undefined ? false : next - elapsed;
}
