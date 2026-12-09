import { connectAppsReturnPath } from "@/lib/connect-apps-return";
import { legacyRouteRedirect } from "@/lib/studio/shell-href";

/** Expo Router's hook for links from outside the app, before they are opened. */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return legacyRouteRedirect(connectAppsReturnPath(path));
}
