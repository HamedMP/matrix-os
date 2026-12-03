import type { JourneyPhase } from './journey.js';

/**
 * Structured platform logging for onboarding paths. Cloud Run parses each JSON
 * stdout line into `jsonPayload`, and the Guardian log sink filters on
 * `jsonPayload.clerkUserId`, `severity` and `jsonPayload.event`, so every
 * user-scoped log should carry the clerkUserId it concerns.
 */
export type LogSeverity = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR';

export type LogFieldValue = string | number | boolean | undefined;

export interface LogFields {
  clerkUserId?: string;
  handle?: string;
  requestId?: string;
  phase?: JourneyPhase;
  errorName?: string;
  [key: string]: LogFieldValue;
}

export const MAX_LOG_STRING_LENGTH = 200;

const BANNED_KEYS = new Set(['token', 'secret', 'authorization', 'email', 'body']);
const RESERVED_KEYS = new Set(['severity', 'event', 'message']);

function truncate(value: string): string {
  return value.length > MAX_LOG_STRING_LENGTH ? value.slice(0, MAX_LOG_STRING_LENGTH) : value;
}

function writeLine(line: string): void {
  try {
    process.stdout.write(`${line}\n`);
  } catch (err: unknown) {
    // stdout is the log sink; if it is gone, stderr is the only place left to say so.
    process.stderr.write(`structured-log write failed: ${err instanceof Error ? err.name : typeof err}\n`);
  }
}

/** Formats a caught value for the `errorName` field without leaking its message. */
export function errorNameOf(err: unknown): string {
  return err instanceof Error ? truncate(err.name) : typeof err;
}

/**
 * Formats a caught value's message for legacy logs that already printed it.
 * logEvent truncates it; new logs should prefer errorNameOf.
 */
export function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Writes one JSON log line to stdout. Never throws. */
export function logEvent(severity: LogSeverity, event: string, fields: LogFields = {}): void {
  const safeEvent = truncate(event);
  const payload: Record<string, unknown> = { severity, event: safeEvent, message: safeEvent };
  for (const [key, value] of Object.entries(fields)) {
    const normalized = key.toLowerCase();
    if (value === undefined || BANNED_KEYS.has(normalized) || RESERVED_KEYS.has(normalized)) continue;
    payload[key] = typeof value === 'string' ? truncate(value) : value;
  }
  let line: string;
  try {
    line = JSON.stringify(payload);
  } catch (err: unknown) {
    line = JSON.stringify({
      severity,
      event: safeEvent,
      message: safeEvent,
      clerkUserId: typeof fields.clerkUserId === 'string' ? truncate(fields.clerkUserId) : undefined,
      logError: err instanceof Error ? err.name : typeof err,
    });
  }
  writeLine(line);
}
