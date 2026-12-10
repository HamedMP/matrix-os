import { ProjectFenceError } from "../collaboration/project-fence.js";
import { FOLDER_PROJECT_LIMIT_MESSAGE, TerminalAgentVerbError } from "../terminal-agent/verbs.js";
import { AgentsError } from "./errors.js";

/**
 * A terminal or project-fence failure as the typed error the agents routes answer with, like
 * the terminal routes do: a blocked or finished pane and a fenced project are 409 conflicts
 * (the caller must act, not retry). Anything unrecognised is returned unchanged.
 */
export function terminalAgentsError(error: unknown): unknown {
  if (error instanceof AgentsError) return error;
  if (error instanceof TerminalAgentVerbError) {
    if (error.code === "folder_project_limit") return new AgentsError("conflict", { reason: error.code, message: FOLDER_PROJECT_LIMIT_MESSAGE });
    if (error.code === "blocked" || error.code === "finished") return new AgentsError("conflict", { reason: error.code });
    if (error.code === "invalid_request" || error.code === "not_found") return new AgentsError(error.code);
    return error;
  }
  if (error instanceof ProjectFenceError) {
    if (error.code === "invalid") return new AgentsError("invalid_request");
    if (error.code === "not_found" || error.code === "conflict" || error.code === "fenced" || error.code === "scope_required") {
      return new AgentsError("conflict", { reason: "project_unavailable" });
    }
    return new AgentsError("unavailable");
  }
  // The runtime's tab rate limit (WS-1 TerminalRateLimitedError, code "capacity"): wait and retry.
  const retryAfterSeconds = rateLimitedRetryAfter(error);
  if (retryAfterSeconds !== undefined) return new AgentsError("rate_limited", { retryAfterSeconds });
  if (isTerminalRuntimeError(error)) {
    if (error.code === "not_found" || error.code === "invalid_request") return new AgentsError(error.code);
    return error;
  }
  return error;
}

/** Whole seconds to wait for a rate-limited tab launch, matched by shape like `isTerminalRuntimeError`. */
function rateLimitedRetryAfter(error: unknown): number | undefined {
  if (!(error instanceof Error) || error.name !== "TerminalRateLimitedError" || (error as { code?: unknown }).code !== "capacity") return undefined;
  const seconds = (error as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 && seconds <= 3_600 ? seconds : undefined;
}

/**
 * `TerminalRuntimeError` by shape, not by import: importing @matrix-os/terminal-runtime here
 * would load its zellij adapter (file-URL module) into every renderer test that imports the
 * agents services.
 */
function isTerminalRuntimeError(error: unknown): error is Error & { code: string } {
  return error instanceof Error && error.name === "TerminalRuntimeError" && typeof (error as { code?: unknown }).code === "string";
}

/** Only the project fence, for calls whose callers read the terminal's own error codes. */
export function fenceAgentsError(error: unknown): unknown {
  return error instanceof ProjectFenceError ? terminalAgentsError(error) : error;
}
