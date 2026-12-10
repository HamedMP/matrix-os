import { sql } from "kysely";

const TERMINAL_PREFIX = "terminal:";
const UNOBSERVED_MODEL = "unknown";
export const TERMINAL_SESSION_PATTERN = `${TERMINAL_PREFIX}%`;

/** A terminal screen can report a limit without identifying the affected pool account or model. */
export function isPassiveTerminalLimit(sessionRef: string, memberId: string | null, model: string): boolean {
  return sessionRef.startsWith(TERMINAL_PREFIX) && memberId === null && model === UNOBSERVED_MODEL;
}

/** Predicate for ai_account_switch_events, including rows recorded before terminal-only handling. */
export const passiveTerminalEvent = sql<boolean>`session_ref LIKE ${TERMINAL_SESSION_PATTERN}
  AND from_member IS NULL AND model = ${UNOBSERVED_MODEL}`;
