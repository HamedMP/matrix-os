import type { DiscoveryErrorCode } from "@matrix-os/contracts/discovery";

const STATUS: Record<DiscoveryErrorCode, 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503> = {
  unavailable: 503,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid_request: 400,
  revision_conflict: 409,
  payload_too_large: 413,
  discovery_link_expired: 404,
  discovery_capacity: 429,
  voice_unavailable: 503,
  import_row_invalid: 400,
  needs_credit: 409,
  not_enough_sources: 409,
  remind_limit: 429,
  server_error: 500,
};

/** Typed Discover failure; routes map it with `discoveryErrorResponse`, never a raw Response. */
export class DiscoveryError extends Error {
  readonly status: number;
  constructor(readonly code: DiscoveryErrorCode, readonly details?: Record<string, unknown>) {
    super(code);
    this.name = "DiscoveryError";
    this.status = STATUS[code];
  }
}

export function statusForCode(code: DiscoveryErrorCode): number {
  return STATUS[code];
}
