/**
 * Stable Discover error codes. Clients allowlist these and show the 78.38 copy;
 * any other code renders the generic message. Never carries provider names,
 * Postgres errors, paths or validation issues.
 */
export const DISCOVERY_ERROR_CODES = [
  "unavailable",
  "unauthorized",
  "forbidden",
  "not_found",
  "invalid_request",
  "revision_conflict",
  "payload_too_large",
  "discovery_link_expired",
  "discovery_capacity",
  "voice_unavailable",
  "import_row_invalid",
  "needs_credit",
  "not_enough_sources",
  "remind_limit",
  "server_error",
] as const;

export type DiscoveryErrorCode = (typeof DISCOVERY_ERROR_CODES)[number];

export const DISCOVERY_ERROR_COPY: Record<DiscoveryErrorCode, string> = {
  unavailable: "Discover is not available on this computer yet.",
  unauthorized: "Sign in to continue.",
  forbidden: "Only programme admins can do this.",
  not_found: "This item no longer exists.",
  invalid_request: "Some details need fixing before this can be saved.",
  revision_conflict: "Someone else changed this. Review their change before saving yours.",
  payload_too_large: "That is too large to save.",
  discovery_link_expired: "This link has expired. Ask for a new one.",
  discovery_capacity: "Tully is in other interviews, try again in a minute.",
  voice_unavailable: "Voice is not available right now. You can answer in writing.",
  import_row_invalid: "The import stopped at a row it could not read.",
  needs_credit: "Add AI credit to keep the analysis going.",
  not_enough_sources: "Ledger needs 5 interviews before it can find patterns.",
  remind_limit: "This person has already had the most reminders allowed.",
  server_error: "Something went wrong. Try again.",
};

export const GENERIC_DISCOVERY_ERROR = DISCOVERY_ERROR_COPY.server_error;

export function isDiscoveryErrorCode(value: unknown): value is DiscoveryErrorCode {
  return typeof value === "string" && (DISCOVERY_ERROR_CODES as readonly string[]).includes(value);
}

/** Copy for an error body from the gateway; unknown or unsafe codes fall back to the generic message. */
export function discoveryErrorMessage(code: unknown): string {
  return isDiscoveryErrorCode(code) ? DISCOVERY_ERROR_COPY[code] : GENERIC_DISCOVERY_ERROR;
}
