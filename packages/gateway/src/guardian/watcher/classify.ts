import { extractAction } from "./actions.js";

/**
 * Classifies one log line into rule signals. Only booleans, enumerated
 * categories and allowlisted action names leave this module; the line itself
 * is never kept.
 */
export const SIGNAL = {
  processExit: 1,
  http5xx: 2,
  providerAuth: 4,
  chatRunFailed: 8,
  appBuildFailed: 16,
  actionFailure: 32,
} as const;

export const CHAT_FAILURE_CATEGORIES = new Set([
  "timeout", "validation", "resource_limit", "state_conflict", "network", "authorization", "unknown",
]);

export interface LineSignals {
  kinds: number;
  /** Allowlisted route/feature name, or "unknown". */
  action: string;
  /** Enumerated chat failure category when `chatRunFailed` is set. */
  chatCategory: string;
}

const PROCESS_EXIT = /\bMain process exited\b/;
const PROVIDER_AUTH = /\b(?:authentication[ _]failed|authentication_error|invalid[ _-]?(?:x-)?api[ _-]?key)\b/i;
const CHAT_RUN_FAILED = /\brun\.completed\b[^\n]*\boutcome[=:]\s*"?failed\b/;
const CHAT_CATEGORY = /\bcategory[=:]\s*"?([a-z_]{1,32})/;
const APP_BUILD_FAILED = /\bbuild_failed\b|\bapp build failed\b/i;
const TEXT_5XX = [
  /\s(5\d\d)\s+\d+(?:\.\d+)?\s?ms\b/,
  /\bstatus(?:Code)?[=:]\s*"?(5\d\d)\b/,
  /\bHTTP\/\d(?:\.\d)?"?\s+(5\d\d)\b/,
];
const ERROR_LEVELS = new Set(["error", "fatal", "critical"]);

function parseFields(message: string): Record<string, unknown> | null {
  if (!message.startsWith("{")) return null;
  try {
    const value: unknown = JSON.parse(message);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

function is5xx(value: unknown): boolean {
  const status = typeof value === "string" && /^\d{3}$/.test(value) ? Number(value) : value;
  return typeof status === "number" && status >= 500 && status <= 599;
}

function isFailureRecord(fields: Record<string, unknown>): boolean {
  const level = fields.level ?? fields.severity;
  if (typeof level === "string" && ERROR_LEVELS.has(level.toLowerCase())) return true;
  if (typeof level === "number" && level >= 50) return true;
  if (typeof fields.errorId === "string" && fields.errorId.startsWith("mx-")) return true;
  if (fields.ok === false || fields.outcome === "failed") return true;
  const error = fields.error;
  return (typeof error === "string" && error.length > 0) || (typeof error === "object" && error !== null);
}

function chatCategory(fields: Record<string, unknown> | null, message: string): string {
  const raw = fields ? fields.category : CHAT_CATEGORY.exec(message)?.[1];
  return typeof raw === "string" && CHAT_FAILURE_CATEGORIES.has(raw) ? raw : "unknown";
}

export function classifyLine(message: string): LineSignals {
  const fields = parseFields(message);
  let kinds = 0;
  if (PROCESS_EXIT.test(message)) kinds |= SIGNAL.processExit;
  if (PROVIDER_AUTH.test(message)) kinds |= SIGNAL.providerAuth;
  if (APP_BUILD_FAILED.test(message)) kinds |= SIGNAL.appBuildFailed;
  const chatFailed = fields
    ? fields.type === "run.completed" && fields.outcome === "failed"
    : CHAT_RUN_FAILED.test(message);
  if (chatFailed) kinds |= SIGNAL.chatRunFailed;
  if (fields ? is5xx(fields.status) || is5xx(fields.statusCode) : TEXT_5XX.some((pattern) => pattern.test(message))) {
    kinds |= SIGNAL.http5xx;
  }
  const action = fields ? extractAction(fields) : "unknown";
  // A 5xx alone is the burst rule's signal; an action failure needs an explicit failure marker.
  if (fields && action !== "unknown" && isFailureRecord(fields)) kinds |= SIGNAL.actionFailure;
  return { kinds, action, chatCategory: chatFailed ? chatCategory(fields, message) : "unknown" };
}
