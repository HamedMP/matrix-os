/**
 * The account deletion grace period (spec 2792 LC-22; open question 27a,
 * decided 7 days on 2026-12-08). One constant for the scheduler, the web
 * deletion page and Native Mobile, so the promise and the deadline agree.
 */
export const ACCOUNT_DELETION_GRACE_DAYS = 7;
export const ACCOUNT_DELETION_GRACE_MS = ACCOUNT_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000;

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"] as const;

/** "seven days" / "seven-day" for copy; digits past ten. */
export function accountDeletionGraceWords(days: number = ACCOUNT_DELETION_GRACE_DAYS): { days: string; adjective: string } {
  const word = days >= 0 && days <= 10 && Number.isInteger(days) ? WORDS[days] : String(days);
  return { days: `${word} ${days === 1 ? "day" : "days"}`, adjective: `${word}-day` };
}
