// One error taxonomy for the whole app (FR-080). Categories cross the IPC
// boundary; raw error text never does.

export type AppErrorCategory =
  | "unauthorized"
  | "offline"
  | "timeout"
  | "notFound"
  | "server"
  | "misconfigured"
  | "fatalSession";

const CATEGORY_MESSAGES: Record<AppErrorCategory, string> = {
  unauthorized: "Your session has expired. Please sign in again.",
  offline: "Can't reach Matrix OS. Check your connection.",
  timeout: "The request timed out. Please try again.",
  notFound: "That item could not be found.",
  server: "Something went wrong. Please try again.",
  misconfigured: "No computer is connected. Select a runtime to continue.",
  fatalSession: "This session has ended.",
};

/** Mirrors `FactoryChatSendOutcome` in @matrix-os/ui control-tower; shared/ does not import the UI package. */
export type AppErrorFactoryOutcome = "sent" | "rate_limited" | "text_only" | "not_delivered";

export class AppError extends Error {
  readonly category: AppErrorCategory;
  // An optional safe, app-level reason CODE from the gateway (e.g.
  // "invalid_session_request", "not_found"). Never a raw provider/DB/path
  // string — only short slugs the gateway emits as { error: { code } }.
  readonly detail?: string;
  readonly httpStatus?: number;
  readonly reason?: "prompt_too_large" | "unsupported_skill";
  // Card chat factory mode (spec 2730): the send reached the factory ("sent"), or
  // it did not and says why. Derived from an allowlisted gateway answer only.
  readonly factory?: AppErrorFactoryOutcome;

  constructor(category: AppErrorCategory, options?: {
    cause?: unknown; detail?: string; httpStatus?: number; reason?: "prompt_too_large" | "unsupported_skill"; factory?: AppErrorFactoryOutcome;
  }) {
    // The message is always the generic copy — the cause stays internal.
    super(CATEGORY_MESSAGES[category], options);
    this.name = "AppError";
    this.category = category;
    if (options?.detail) this.detail = options.detail;
    if (options?.httpStatus !== undefined) this.httpStatus = options.httpStatus;
    if (options?.reason !== undefined) this.reason = options.reason;
    if (options?.factory !== undefined) this.factory = options.factory;
  }
}

// Gateway error codes are short lower_snake slugs; anything else (provider
// names, paths, long strings) is rejected so it never reaches the UI.
export function safeErrorDetail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return /^[a-z][a-z0-9_]{2,48}$/.test(value) ? value : undefined;
}

export function categoryMessage(category: AppErrorCategory): string {
  return CATEGORY_MESSAGES[category];
}

export function classifyHttpStatus(status: number): AppErrorCategory {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "notFound";
  return "server";
}

export function classifyTransportError(err: unknown): AppErrorCategory {
  if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return "timeout";
  }
  if (err instanceof TypeError) return "offline";
  return "server";
}
