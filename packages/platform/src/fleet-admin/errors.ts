import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { FleetAdminErrorCode } from '@matrix-os/contracts/fleet-admin';

/** Typed fleet admin failure. Clients only ever see its stable code (spec 2731 §5.4). */
export class FleetAdminError extends Error {
  constructor(readonly code: FleetAdminErrorCode, options?: { cause?: unknown }) {
    super(code, options);
    this.name = 'FleetAdminError';
  }
}

const STATUS: Readonly<Record<FleetAdminErrorCode, ContentfulStatusCode>> = Object.freeze({
  unauthorized: 401,
  not_staff: 403,
  forbidden: 403,
  step_up_required: 403,
  invalid_request: 400,
  not_found: 404,
  conflict: 409,
  billing_suspended: 409,
  expired: 409,
  limit: 422,
  rate_limited: 429,
  unavailable: 503,
  internal: 500,
});

export function fleetAdminErrorStatus(code: FleetAdminErrorCode): ContentfulStatusCode {
  return STATUS[code];
}

/** The one mapper from any thrown value to a client response. Details stay in the server log. */
export function fleetAdminErrorResponse(
  c: Context,
  err: unknown,
  log: (context: string, err: unknown) => void,
): Response {
  const code: FleetAdminErrorCode = err instanceof FleetAdminError ? err.code : 'internal';
  if (code === 'internal' || code === 'unavailable') log(`[fleet-admin] ${c.req.method} ${c.req.routePath}`, err);
  c.header('Cache-Control', 'no-store');
  return c.json({ error: code }, STATUS[code]);
}
