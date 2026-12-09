import type { LocalCreateFailure } from "../../../../shared/local-terminals";
import type { LocalTerminalsNotice } from "./use-local-terminals";

/**
 * What a failed local-terminal action says, shared by the Terminal window and Studio so neither fails
 * silently. Why a terminal on this device did not start, as the main process classified it.
 */
export const LOCAL_CREATE_FAILURE: Record<LocalCreateFailure, string> = {
  timeout: "Couldn't start a terminal: this device's terminal service did not answer. Try again.",
  busy: "Couldn't start a terminal: this device's terminal service is busy. Try again.",
  disconnected: "Couldn't start a terminal: this device's terminal service stopped. Try again.",
  refused: "Couldn't start a terminal: this device's terminal service refused it. Try again.",
  protocol: "Couldn't start a terminal: this device's terminal service answered unexpectedly. Restart the app.",
  folder: "Couldn't start a terminal: that folder is not in your home folder.",
  unknown: "Couldn't start a terminal. Try again.",
};

export const LOCAL_NOTICE: Record<Exclude<LocalTerminalsNotice, null>, string> = {
  "create-failed": "Couldn't start a terminal. Try again.",
  "create-rate-limited": "Too many terminals started at once. Try again in a moment.",
  "rename-failed": "Couldn't rename that terminal. Try again.",
  "end-failed": "Couldn't end that terminal. Try again.",
};

/** The text for a local-terminal notice, using the main process's classified reason when there is one. */
export function localTerminalNoticeText(notice: LocalTerminalsNotice, createFailure: LocalCreateFailure | null): string | null {
  if (!notice) return null;
  if (notice === "create-failed" && createFailure) return LOCAL_CREATE_FAILURE[createFailure];
  return LOCAL_NOTICE[notice];
}
