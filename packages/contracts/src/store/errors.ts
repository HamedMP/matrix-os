/**
 * Spec 2786 (WS-8) Matrix Store error codes. Clients only ever see these codes;
 * services throw `StoreError(code, cause)` and one mapper per app turns it into
 * a status. Misconfiguration is `unavailable`, never `not_found`.
 */
import type { StoreOrgApprovalBlock } from "./org.js";

export const STORE_ERROR_CODES = [
  "invalid_request",
  "not_found",
  "conflict",
  "busy",
  "too_large",
  "unavailable",
  "approval_required",
  /** The owner's organization has not approved this release: only an org admin can. Distinct from `approval_required`, which the owner can answer themself. */
  "org_approval_required",
  "incompatible",
  "paused",
  "forbidden",
] as const;

export type StoreErrorCode = (typeof STORE_ERROR_CODES)[number];

const STATUS: Record<StoreErrorCode, 400 | 403 | 404 | 409 | 413 | 423 | 429 | 503> = {
  invalid_request: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  incompatible: 409,
  approval_required: 423,
  org_approval_required: 423,
  too_large: 413,
  busy: 429,
  paused: 503,
  unavailable: 503,
};

export function storeErrorStatus(code: StoreErrorCode): 400 | 403 | 404 | 409 | 413 | 423 | 429 | 503 {
  return STATUS[code];
}

export function isStoreErrorCode(value: unknown): value is StoreErrorCode {
  return typeof value === "string" && (STORE_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * What a refusal may tell the client besides its code. Each field is typed, belongs to named codes
 * and is validated again by the mapper that sends it; nothing else of an error leaves the server.
 */
export interface StoreErrorDetail {
  /** With `approval_required` / `org_approval_required` from the org gate: what the member can ask for. */
  block?: StoreOrgApprovalBlock;
}

export class StoreError extends Error {
  override readonly name = "StoreError";
  constructor(readonly code: StoreErrorCode, readonly internalCause?: unknown, readonly detail?: StoreErrorDetail) {
    super(code);
  }
}

/** Fixed user-facing copy per code. The UI never renders a server string. */
export const STORE_ERROR_COPY: Record<StoreErrorCode | "unknown", string> = {
  invalid_request: "That request didn't look right. Try again.",
  forbidden: "You don't have access to this.",
  not_found: "This app isn't in the Matrix Store.",
  conflict: "Changed elsewhere. Review and try again.",
  busy: "Matrix is busy with other installs. Try again in a moment.",
  too_large: "That's too large.",
  unavailable: "The Matrix Store is unavailable right now.",
  approval_required: "This needs approval first.",
  org_approval_required: "This needs your organization's approval first.",
  incompatible: "This app needs a newer Matrix.",
  paused: "The Matrix Store is paused right now. Your installed apps still work.",
  unknown: "Something went wrong. Try again.",
};

export function storeErrorCopy(code: unknown): string {
  return isStoreErrorCode(code) ? STORE_ERROR_COPY[code] : STORE_ERROR_COPY.unknown;
}
