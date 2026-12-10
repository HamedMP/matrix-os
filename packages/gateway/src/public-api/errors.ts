import type { Context } from "hono";
import { appOsFailure, type AppOsErrorCode, type AppOsFailure } from "@matrix-os/contracts/app-os";

/** HTTP status of each App OS error code on the public REST surface (spec 2773 "Errors"). */
export const PUBLIC_API_ERROR_STATUS = {
  invalid_request: 400,
  undeclared: 403,
  approval_required: 403,
  denied: 403,
  not_found: 404,
  conflict: 409,
  too_large: 413,
  busy: 429,
  unavailable: 503,
} as const satisfies Record<AppOsErrorCode, number>;

export const PUBLIC_API_RETRY_AFTER_SECONDS = 5;

/** The one mapper from a failure to a response: fixed message, mapped status, no details. */
export function publicApiFailureResponse(context: Context, failure: AppOsFailure): Response {
  context.header("Cache-Control", "no-store");
  if (failure.error.code === "busy") context.header("Retry-After", String(PUBLIC_API_RETRY_AFTER_SECONDS));
  return context.json(failure, PUBLIC_API_ERROR_STATUS[failure.error.code]);
}

export function publicApiError(context: Context, code: Exclude<AppOsErrorCode, "approval_required">): Response {
  return publicApiFailureResponse(context, appOsFailure(code));
}
