import type { Context } from "hono";
import type { AgentsErrorCode } from "@matrix-os/contracts/agents-orchestration";

/** Typed service error; one mapper turns it into a response (no raw Response throws). */
export class AgentsError extends Error {
  constructor(readonly code: AgentsErrorCode, readonly detail?: unknown) {
    super(code);
    this.name = "AgentsError";
  }
}

const STATUS: Record<AgentsErrorCode, 400 | 403 | 404 | 409 | 413 | 422 | 429 | 503> = {
  invalid_request: 400,
  forbidden: 403,
  not_found: 404,
  stale_revision: 409,
  stale_approval: 409,
  wait_cycle: 409,
  conflict: 409,
  too_deep: 422,
  payload_too_large: 413,
  rate_limited: 429,
  feature_disabled: 503,
  unavailable: 503,
};

export function agentsErrorStatus(code: AgentsErrorCode): number {
  return STATUS[code];
}

/** Maps any thrown value to a generic response; real errors stay in server logs. */
export function agentsErrorResponse(c: Context, error: unknown, label: string): Response {
  if (error instanceof AgentsError) {
    const body: Record<string, unknown> = { error: error.code };
    // Typed detail (e.g. the current approval on stale_approval) is spread beside the code.
    if (error.detail && typeof error.detail === "object" && !Array.isArray(error.detail)) Object.assign(body, error.detail);
    const retryAfter = (error.detail as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
    if (error.code === "rate_limited" && typeof retryAfter === "number" && Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 3_600) {
      return c.json(body, 429, { "Retry-After": String(retryAfter) });
    }
    return c.json(body, STATUS[error.code]);
  }
  console.error(`[agents] ${label} failed:`, error instanceof Error ? error.name : "unknown_error", error instanceof Error ? error.message : "");
  return c.json({ error: "unavailable" }, 503);
}
