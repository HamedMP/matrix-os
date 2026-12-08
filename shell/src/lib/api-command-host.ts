import { toast } from "sonner";
import { createApiCommandHost, createStudioNavigation, type StudioSettingsHost } from "@matrix-os/ui/studio-commands";
import { useDesktopMode } from "@/stores/desktop-mode";
import { getShellMatrixClient } from "./matrix-client";

/** The Web Studio host's WS-2 ⌘K host: `registerApiStudioCommands(registerStudioCommand, createShellApiCommandHost(studioHost))`. */
export function createShellApiCommandHost(studioHost: StudioSettingsHost) {
  return createApiCommandHost({
    navigation: createStudioNavigation(studioHost, (mode) => useDesktopMode.getState().setMode(mode)),
    client: getShellMatrixClient,
    notify: (message) => { toast(message); },
  });
}
