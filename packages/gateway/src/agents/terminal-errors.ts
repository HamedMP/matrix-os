import { ProjectFenceError } from "../collaboration/project-fence.js";
import { TerminalAgentVerbError } from "../terminal-agent/verbs.js";
import { AgentsError } from "./errors.js";

/**
 * A terminal or project-fence failure as the typed error the agents routes answer with, like
 * the terminal routes do: a blocked or finished pane and a fenced project are 409 conflicts
 * (the caller must act, not retry). Anything unrecognised is returned unchanged.
 */
export function terminalAgentsError(error: unknown): unknown {
  if (error instanceof AgentsError) return error;
  if (error instanceof TerminalAgentVerbError) {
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
  if (isTerminalRuntimeError(error)) {
    if (error.code === "not_found" || error.code === "invalid_request") return new AgentsError(error.code);
    return error;
  }
  return error;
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
