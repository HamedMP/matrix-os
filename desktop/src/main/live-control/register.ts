// Where the Live Control helper lives and how it is wired at start-up, kept
// out of the main entry so that file only gains one call.
import { join } from "node:path";
import { createLiveControlHelper } from "./helper-client";
import { registerLiveControlMacIpc } from "./mac-screen";

const HELPER_NAME = "live-control-helper";

/**
 * A packaged app carries the helper in its resources; a development run uses
 * the one `pnpm --dir desktop run build:live-control-helper` builds. A build
 * without it reports the Mac screen as unsupported, so nothing is offered.
 */
export function liveControlHelperPath(input: { platform: NodeJS.Platform; isPackaged: boolean; resourcesPath: string; appPath: string }): string | null {
  if (input.platform !== "darwin") return null;
  return input.isPackaged ? join(input.resourcesPath, "live-control", HELPER_NAME) : join(input.appPath, "build", "live-control", HELPER_NAME);
}

export function installLiveControlMac(ipc: Parameters<typeof registerLiveControlMacIpc>[0], options: {
  platform: NodeJS.Platform; isPackaged: boolean; resourcesPath: string; appPath: string;
  isTrustedSender(event: unknown): boolean;
  openExternal(url: string): Promise<void>;
}) {
  const path = liveControlHelperPath(options);
  return registerLiveControlMacIpc(ipc, {
    helper: path ? createLiveControlHelper({ path }) : null,
    isTrustedSender: options.isTrustedSender,
    openExternal: options.openExternal,
  });
}
