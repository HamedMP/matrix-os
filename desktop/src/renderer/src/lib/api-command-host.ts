import { toast } from "sonner";
import { createApiCommandHost, createStudioNavigation, type StudioSettingsHost } from "@matrix-os/ui/studio-commands";
import { useConnection } from "../stores/connection";
import { useNativeDesktopMode } from "../stores/native-desktop-mode";
import { matrixClientFor } from "./matrix-client";

/** The Electron Studio host's WS-2 ⌘K host: `registerApiStudioCommands(registerStudioCommand, createDesktopApiCommandHost(studioHost))`. */
export function createDesktopApiCommandHost(studioHost: StudioSettingsHost) {
  return createApiCommandHost({
    navigation: createStudioNavigation(studioHost, (mode) => useNativeDesktopMode.getState().setMode(mode)),
    // Read at call time: the connected computer can change after registration.
    client: () => { const api = useConnection.getState().api; return api ? matrixClientFor(api) : null; },
    notify: (message) => { toast(message); },
  });
}
