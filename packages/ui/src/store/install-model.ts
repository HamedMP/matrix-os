import type { StoreConnection, StoreInstallJob, StoreInstallPlan, StoreInstalledApp, StoreWorksWith } from "@matrix-os/contracts/store";

export type InstallStep = "integrations" | "permissions" | "progress";

/** R-IN-1: three steps; a listing with no integrations skips step 1. */
export function installSteps(plan: Pick<StoreInstallPlan, "integrations">): InstallStep[] {
  return plan.integrations.length > 0 ? ["integrations", "permissions", "progress"] : ["permissions", "progress"];
}

export function isServiceConnected(service: string, inventory: readonly StoreConnection[] | null | undefined): boolean {
  return (inventory ?? []).some(c => c.service === service && c.status === "active");
}

/** Services the user is about to install without: every unconnected integration counts as skipped. */
export function skippedServices(integrations: readonly StoreWorksWith[], inventory: readonly StoreConnection[] | null | undefined): StoreWorksWith[] {
  return integrations.filter(s => !isServiceConnected(s.id, inventory));
}

/**
 * The selection the owner reviews and the install request sends: unconnected services, plus every
 * service the owner chose to install without. That choice holds even when the service connects
 * afterwards (a sign-in that finishes late, another window), so the app is never granted it.
 */
export function reviewedSkips(integrations: readonly StoreWorksWith[], inventory: readonly StoreConnection[] | null | undefined, ownerSkipped: readonly string[]): StoreWorksWith[] {
  const chosen = new Set(ownerSkipped);
  return integrations.filter(s => chosen.has(s.id) || !isServiceConnected(s.id, inventory));
}

export function humanizeAction(action: string): string {
  const words = action.replace(/_/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The five R-IN-8 progress lines; bundled apps copy from the OS instead of downloading and verifying. */
export function progressLines(job: Pick<StoreInstallJob, "firstParty" | "version">, services: readonly StoreWorksWith[]): string[] {
  const linking = services.length > 0 ? `Linking ${services.map(s => s.name).join(", ")}` : "Setting up its permissions";
  return job.firstParty
    ? [`Copied version ${job.version} from Matrix`, "Creating its database tables", linking, "Adding it to your Desktop"]
    : [`Downloaded version ${job.version}`, "Checked the signature and privacy report", "Creating its database tables", linking, "Adding it to your Desktop"];
}

export function isTerminal(job: Pick<StoreInstallJob, "state">): boolean {
  return job.state === "installed" || job.state === "failed";
}

/** Consecutive failed status checks after which the Store stops asking on its own. */
export const JOB_POLL_MAX_FAILURES = 6;

/** A status error no retry can fix: the gateway no longer has the job (it expired), or refuses the request. */
export function isPermanentJobError(code: string): boolean {
  return code === "not_found" || code === "forbidden" || code === "invalid_request";
}

/** Wait before the next status check: `baseMs` while healthy, doubling per consecutive failure, at most 16 times as long. */
export function jobPollDelay(baseMs: number, failures: number): number {
  return baseMs * 2 ** Math.min(failures, 4);
}

/**
 * How a job the gateway no longer knows ended, from what is installed on the computer: installed
 * when its listing is there, otherwise failed (an install that did not finish leaves nothing).
 *
 * An app that is there but not settled (`pendingPublication`: the computer may still take it
 * back) decides nothing: the job is returned still running, as a new object, so its follower
 * asks again, exactly as it does for a job the gateway reports as publishing.
 */
export function settleLostJob(job: StoreInstallJob, installed: readonly Pick<StoreInstalledApp, "listingId" | "launchPath" | "version" | "pendingPublication">[]): StoreInstallJob {
  const app = installed.find(item => item.listingId === job.listingId);
  if (!app) return { ...job, state: "failed", errorCode: null, failedStep: null };
  if (app.pendingPublication) return { ...job };
  return { ...job, state: "installed", stepsDone: progressLines(job, []).length, launchPath: app.launchPath, version: app.version, errorCode: null, failedStep: null };
}

export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * How to give an installed app a service it was installed without. Connecting the service later
 * only links the account: the app's access is set at install, so it has to be installed again.
 */
export function restoreAccessCopy(names: readonly string[]): string {
  return `To add access later, connect ${joinNames(names)}, then uninstall the app in My apps and install it again. Its data is kept.`;
}
