import type { CloseReason, ErrorCode, OperationState, TabStatus, Workspace } from "./matrix-os";

const UPDATED = "This app was updated. Reload it.";
const UNDECLARED = "This app does not list the permission it needs. Add it to permissions in matrix.json.";

export const MISSING_API = "This version of Matrix cannot show terminals in apps. Update Matrix, then reopen this app.";
export const CONNECTION_LOST = "The connection to Matrix was lost. The terminal keeps running.";
/** The API cannot withdraw a request, and a late answer would take the input from another window. */
export const OPENING = "Opening. If Matrix asks for your approval, answer it first. Then you can close this terminal or choose another.";
export const INPUT_REFUSED = "Matrix did not accept your typing. Another window may be using this terminal.";
export const PASTE_TOO_LARGE = "That paste is too large. Save the text as a file and open it in the terminal.";
export const NO_TABS = "No terminals are open. Open one in the Matrix Terminal and it appears here.";

/** Why the list, or anything else that never asks the owner, failed. */
export const ERROR_COPY: Record<ErrorCode, string> = {
  invalid_request: "Matrix did not accept this request. Reload the app.",
  undeclared: UNDECLARED,
  approval_required: "Matrix needs your approval before this app can do that.",
  denied: "Matrix does not let this app use terminals. Only a personal app built on this computer can.",
  not_found: "This terminal no longer exists.",
  conflict: UPDATED,
  busy: "Matrix is busy. Wait a moment, then try again.",
  too_large: "That is too much data to send.",
  unavailable: "Terminals are unavailable right now.",
};

/** Attaching asks the owner, so here `denied` is usually their answer. */
export const ATTACH_ERROR_COPY: Record<ErrorCode, string> = {
  ...ERROR_COPY,
  denied: "This app is not allowed to open this terminal. If you chose Don't allow, close and reopen the app to be asked again.",
};

export const CLOSE_COPY: Record<CloseReason, string> = {
  closed: "This terminal was closed in the app. It keeps running.",
  ended: "This terminal finished.",
  overflow: "Data arrived faster than it could be handled, so the connection closed. The terminal keeps running.",
  denied: "Access to this terminal ended. Check App permissions in Settings.",
  conflict: UPDATED,
  unavailable: CONNECTION_LOST,
};

/** What opening a terminal will do. The app asks for nothing until the owner opens one. */
export const ATTACH_STATE_COPY: Record<Exclude<OperationState, "available">, string> = {
  needs_approval: "Matrix will ask for your approval when you open a terminal.",
  undeclared: UNDECLARED,
  denied: ERROR_COPY.denied,
  unavailable: "Terminals cannot be opened right now.",
};

export const TAB_STATUS_COPY: Record<TabStatus, string> = {
  starting: "Starting", running: "Running", idle: "Idle", exited: "Finished", failed: "Failed", unavailable: "Unavailable",
};

export function workspaceName({ scope, projectId }: Workspace): string {
  return scope === "main" ? "Main" : projectId ?? "Project";
}

/** Errors come from another script context: read the code, never use `instanceof`. */
export function errorCode(error: unknown): ErrorCode {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return typeof code === "string" && Object.hasOwn(ERROR_COPY, code) ? code as ErrorCode : "unavailable";
}
