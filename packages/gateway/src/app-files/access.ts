import { APP_FILES_PERMISSION } from "@matrix-os/contracts/app-files";
import { isTrustedFirstParty, resolveInstalledApp } from "../app-os/trust.js";

/**
 * True only when `app` names exactly one installed manifest that is
 * first-party, personal, not hidden, not imported or forked, and declares the
 * `files` permission. The manifest is re-read on every request, so a trust or
 * permission downgrade takes effect immediately even while the app index is
 * cached. Same resolution rules as the app capability policy.
 */
export async function appFilesAllowed(homePath: string, app: string): Promise<boolean> {
  const resolved = await resolveInstalledApp(homePath, app);
  return resolved !== null && isTrustedFirstParty(resolved) && resolved.manifest.permissions.includes(APP_FILES_PERMISSION);
}
