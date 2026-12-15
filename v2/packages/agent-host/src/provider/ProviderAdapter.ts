import type { Failure, ImageMimeType, Selection, ToolCall, TurnTokenUsage } from "../chat.ts";

export interface ProviderImage {
  path: string;
  mimeType: ImageMimeType;
}

export interface ProviderSession {
  binary: string;
  text: string;
  images: readonly ProviderImage[];
  cwd: string;
  selection: Selection;
  nativeThreadId: string | null;
  fork: boolean;
  notice: (title: string, message: string, server: string | null) => void;
  signal: AbortSignal;
  bindSteer?: (send: (text: string) => Promise<void>) => void;
  started: (nativeThreadId: string) => void;
  delta: (key: string, kind: "assistant_message" | "reasoning", text: string, final?: boolean) => void;
  tool: (
    key: string,
    update: Partial<Pick<ToolCall, "name" | "title" | "inputPreview" | "status" | "outputBytes">>,
  ) => void;
  approve: (command: string, signal: AbortSignal) => Promise<boolean>;
}
export type Terminal =
  | { status: "completed" | "interrupted"; usage?: TurnTokenUsage }
  | { status: "failed"; failure: Failure; usage?: TurnTokenUsage };
export type ProviderAdapter = (session: ProviderSession) => Promise<Terminal>;

export function resetAt(resetsAt: unknown) {
  const resetMs = typeof resetsAt === "number" ? resetsAt * 1000 : NaN;
  return Number.isFinite(resetMs) && resetMs > 0 && resetMs < 8.64e15 ? new Date(resetMs).toISOString() : null;
}

export function failure(reason: unknown, reset: string | null = null): Failure {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (/usage.?limit|rate.?limit|quota|too many requests|\b429\b|limit exceeded|hit your limit/i.test(message))
    return { class: "usage_limit", message: "Usage limit reached.", resetAt: reset, retryable: true };
  if (/permission|not logged in|unauthorized|authentication|\b40[13]\b/i.test(message))
    return {
      class: "permission",
      message: "Check the harness login and permissions.",
      resetAt: null,
      retryable: false,
    };
  if (/transport|timed? out|timeout|connection|exited|stream ended|disconnected/i.test(message))
    return { class: "transport", message: "Lost the connection to the harness.", resetAt: null, retryable: true };
  return {
    class: "harness_error",
    message: "The harness could not complete this turn.",
    resetAt: null,
    retryable: true,
  };
}
