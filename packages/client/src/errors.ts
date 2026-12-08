import { APP_OS_ERROR_CODES, type AppOsErrorCode } from "@matrix-os/contracts/app-os";

/**
 * Every error the SDK raises has one of these codes and the fixed message of
 * its code (spec 2773 S6). A server string never reaches a screen: UI renders
 * `clientErrorMessage(code)` only.
 */
export const CLIENT_ERROR_CODES = [...APP_OS_ERROR_CODES, "unauthorized", "timeout", "offline", "update_required"] as const;
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number];

export const GENERIC_ERROR_MESSAGE = "Something went wrong";

export const CLIENT_ERROR_MESSAGES: Readonly<Record<ClientErrorCode, string>> = Object.freeze({
  invalid_request: "That request isn't valid",
  undeclared: "This view doesn't have permission for that",
  approval_required: "This needs your approval in Matrix",
  denied: "You don't have access to that",
  not_found: "Not found",
  conflict: "This changed somewhere else. Reload and try again",
  busy: "Too many requests. Try again in a moment",
  too_large: "That is too large",
  unavailable: "This is unavailable right now",
  unauthorized: "Sign in to Matrix again",
  timeout: "Matrix took too long to answer",
  offline: "Can't reach this computer",
  /** The computer runs a Matrix release without the public API (spec 2773 E15). */
  update_required: "Update this computer to use this",
} satisfies Record<ClientErrorCode, string>);

export function isClientErrorCode(code: unknown): code is ClientErrorCode {
  return typeof code === "string" && (CLIENT_ERROR_CODES as readonly string[]).includes(code);
}

/** The text to show for a code, or the generic message for anything unknown. */
export function clientErrorMessage(code: unknown): string {
  return isClientErrorCode(code) ? CLIENT_ERROR_MESSAGES[code] : GENERIC_ERROR_MESSAGE;
}

export class MatrixClientError extends Error {
  readonly code: ClientErrorCode;
  /** For approval_required: the scope to approve, when the server named one. */
  readonly scope?: string;
  constructor(code: ClientErrorCode, options: { scope?: string; cause?: unknown } = {}) {
    super(CLIENT_ERROR_MESSAGES[code], options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "MatrixClientError";
    this.code = code;
    if (options.scope) this.scope = options.scope;
  }
}

export function isMatrixClientError(error: unknown): error is MatrixClientError {
  return error instanceof MatrixClientError;
}

/** Codes from a server reply. Unknown codes become `unavailable`, never the server's own text. */
export function errorFromServerCode(code: unknown, scope?: unknown): MatrixClientError {
  // Client-side states are never taken from a server.
  const known: AppOsErrorCode | "unauthorized" | null = isClientErrorCode(code) && code !== "timeout" && code !== "offline" && code !== "update_required" ? code : null;
  return new MatrixClientError(known ?? "unavailable", typeof scope === "string" ? { scope } : {});
}
