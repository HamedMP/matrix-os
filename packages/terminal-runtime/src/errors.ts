export const TERMINAL_RUNTIME_ERROR_CODES = [
  "invalid_request",
  "not_found",
  "conflict",
  "confirmation_required",
  "capacity",
  "unavailable",
  "failed",
] as const;

export type TerminalRuntimeErrorCode = typeof TERMINAL_RUNTIME_ERROR_CODES[number];

export const TERMINAL_RUNTIME_PROTOCOL_ERROR_CODES = [
  "invalid_request",
  "not_found",
  "conflict",
  "unavailable",
  "failed",
] as const;

export type TerminalRuntimeProtocolErrorCode = typeof TERMINAL_RUNTIME_PROTOCOL_ERROR_CODES[number];

const SAFE_MESSAGES: Record<TerminalRuntimeErrorCode, string> = {
  invalid_request: "Invalid terminal runtime request",
  not_found: "Terminal operation failed",
  conflict: "Terminal state changed",
  confirmation_required: "Terminal termination confirmation required",
  capacity: "Terminal capacity reached",
  unavailable: "Terminal operation unavailable",
  failed: "Terminal operation failed",
};

export class TerminalRuntimeError extends Error {
  readonly code: TerminalRuntimeErrorCode;

  constructor(code: TerminalRuntimeErrorCode, message = SAFE_MESSAGES[code], options?: ErrorOptions) {
    super(message, options);
    this.name = "TerminalRuntimeError";
    this.code = code;
  }
}

const RATE_LIMITED_MESSAGE = /^Terminal creation rate limited; retry in (\d{1,4})s$/;

/**
 * New terminals are being started faster than the runtime's rate allows (spec
 * 2772 E4). Its code stays `capacity` for callers that only know that one; a
 * caller that can answer "retry later" checks for this class.
 */
export class TerminalRateLimitedError extends TerminalRuntimeError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterMs: number) {
    const seconds = Math.min(3_600, Math.max(1, Math.ceil(retryAfterMs / 1_000)));
    super("capacity", `Terminal creation rate limited; retry in ${seconds}s`);
    this.name = "TerminalRateLimitedError";
    this.retryAfterSeconds = seconds;
  }
}

export function terminalRuntimeErrorDetails(error: unknown): {
  code: TerminalRuntimeProtocolErrorCode;
  message: string;
} {
  // The protocol's codes are fixed; like capacity, the message tells it apart.
  if (error instanceof TerminalRateLimitedError) return { code: "conflict", message: error.message };
  if (error instanceof TerminalRuntimeError) {
    const code = error.code === "confirmation_required" || error.code === "capacity"
      ? "conflict"
      : error.code;
    return { code, message: SAFE_MESSAGES[error.code] };
  }
  return { code: "failed", message: SAFE_MESSAGES.failed };
}

export function terminalRuntimeErrorFromDetails(input: {
  code: TerminalRuntimeProtocolErrorCode;
  message: string;
}): TerminalRuntimeError {
  if (input.code === "conflict" && input.message === SAFE_MESSAGES.confirmation_required) {
    return new TerminalRuntimeError("confirmation_required");
  }
  if (input.code === "conflict" && input.message === SAFE_MESSAGES.capacity) {
    return new TerminalRuntimeError("capacity");
  }
  const retry = input.code === "conflict" ? RATE_LIMITED_MESSAGE.exec(input.message) : null;
  if (retry) return new TerminalRateLimitedError(Number(retry[1]) * 1_000);
  return new TerminalRuntimeError(input.code);
}

/** Storage failures stay fatal even when a session adapter encounters them. */
export class TerminalRuntimeStorageError extends TerminalRuntimeError {
  constructor(cause?: unknown, message = "Terminal runtime storage unavailable") {
    super("unavailable", message, { cause });
    this.name = "TerminalRuntimeStorageError";
  }
}

export type ZellijStructuredCommand = "list-tabs" | "list-panes";
export type ZellijOutputErrorReason = "non_json" | "schema_invalid";

/** A structured Zellij response was unreadable. Keep only diagnostic metadata. */
export class ZellijOutputError extends TerminalRuntimeError {
  constructor(
    readonly command: ZellijStructuredCommand,
    readonly reason: ZellijOutputErrorReason,
    readonly invalidFields: readonly string[] = [],
  ) {
    super("unavailable");
    this.name = "ZellijOutputError";
  }
}
