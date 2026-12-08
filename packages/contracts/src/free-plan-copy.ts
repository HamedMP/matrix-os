/**
 * User-facing copy for the Free plan (spec 2691, ENG-520). Every surface a free
 * owner sees (the platform sign-up and setup pages, the shell's install step and
 * Settings > Billing, Native Mobile, and the CLI) reads these strings so the plan
 * is described the same way everywhere. Plain strings only: the platform inlines
 * them into its pre-VPS page script.
 */
export const FREE_PLAN_COPY = {
  planName: "Free",
  /** What the plan includes. */
  summary:
    "A full Matrix computer at no cost: 2 GB of memory that grows to 8 GB as you work, 40 GB of disk, and $5 of Matrix AI every day (up to $20 a month).",
  preinstalls:
    "Claude Code and Codex come preinstalled on your free computer. You can install OpenCode or Pi later from the Terminal’s + menu.",
  sleep:
    "Your free computer sleeps after 60 minutes without use and wakes in a few seconds when you open it. Scheduled jobs wake it on time.",
  /**
   * Neutral note where a plan section would otherwise look empty. Self-serve
   * free-to-paid upgrade does not exist yet, so free owners see no upgrade action.
   */
  morePlans: "More plans for free computers are coming soon.",
  /** Shown when the free plan has no room for another computer. */
  capacityFull: "Free computers are at capacity right now. Try again in a few minutes.",
  /** A free setup start the platform did not accept for another reason. */
  setupRetry: "Matrix could not start setting up your computer. Try again.",
  setupLabel: "Set up",
  settingUpLabel: "Setting up…",
  /** The setup button after a refused start, such as a full free plan. */
  retryLabel: "Try again",
  /** Where the exact idle threshold is not known on screen (spec 2792 LC-4: it is deployment config). */
  sleepWhenIdle:
    "Your free computer sleeps when it has been idle for a while and wakes in a few seconds when you open it. Scheduled jobs wake it on time.",
  /** Sign-up page lead when the Free plan is open. */
  signUpLead: "Start on the Free plan. No card needed.",
} as const;

/** The provisioning response code for "free capacity is full" (`POST /api/auth/provision-runtime`, `POST /api/journey/retry-provision`). */
export const FREE_CAPACITY_FULL_CODE = "busy" as const;

/**
 * The sleep sentence for a configured idle threshold (spec 2792 LC-4). The
 * platform derives it from `MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES`, the same
 * value the sleeper uses; `FREE_PLAN_COPY.sleep` stays for older clients.
 */
export function freePlanSleepSentence(idleMinutes?: number): string {
  if (idleMinutes === undefined) return FREE_PLAN_COPY.sleepWhenIdle;
  const minutes = Math.max(1, Math.round(idleMinutes));
  const span = minutes % 60 === 0 && minutes >= 120 ? `${minutes / 60} hours` : `${minutes} minutes`;
  return `Your free computer sleeps after ${span} without use and wakes in a few seconds when you open it. Scheduled jobs wake it on time.`;
}

/** The Studio v2 idle threshold (spec 2792 LC-4, open question 1: 6 h). */
export const FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2 = 360;
