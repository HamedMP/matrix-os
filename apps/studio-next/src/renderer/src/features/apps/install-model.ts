import type { StoreInstallJobSchema } from "@matrix-os/contracts/store";
import type { z } from "zod/v4";

type Job = Pick<z.infer<typeof StoreInstallJobSchema>, "state" | "stepsDone" | "failedStep">;

/** The five progress lines (R-IN-8), in the user's words. */
export const INSTALL_STEP_LABELS = ["Downloaded", "Verified", "Tables ready", "Linked to your accounts", "On your desktop"] as const;

/** Each line is done, current (the next one while installing) or upcoming; a failed line shows as current. */
export function stepState(job: Job, index: number): "done" | "current" | "upcoming" {
  if (job.state === "installed" || index < job.stepsDone) return "done";
  if (job.state === "failed") return index === (job.failedStep ?? job.stepsDone) ? "current" : "upcoming";
  return index === job.stepsDone ? "current" : "upcoming";
}

const MESSAGES: Record<string, string> = {
  busy: "Another install is running on this computer. Try again in a moment.",
  stalled: "The install stopped. Try again.",
  changed: "The listing changed while you were looking. Open it again.",
  download_failed: "The download didn’t finish. Try again.",
  verify_failed: "The app didn’t pass the safety check, so it wasn’t installed.",
  tables_failed: "Its tables couldn’t be set up. Nothing was changed.",
  grants_failed: "It couldn’t be linked to your accounts. Nothing was changed.",
  publish_failed: "It couldn’t be added to your desktop. Try again.",
  install_disabled: "Installing is turned off on this computer.",
};

/** A short sentence for a failed plan, start or job. Never the server's text. */
export function installError(error: { status: number; code: string | null } | null): string {
  if (error?.code && MESSAGES[error.code]) return MESSAGES[error.code]!;
  if (error?.status === 404) return "This app isn’t in the Store anymore.";
  if (error?.status === 403) return "Installing needs your owner session on this computer.";
  if (error?.status === 503) return "The Store is unavailable on this computer right now.";
  return "Couldn’t install it. Try again.";
}
