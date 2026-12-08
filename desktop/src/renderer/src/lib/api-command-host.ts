import { toast } from "sonner";
import { createApiCommandHost, type StudioNavigation } from "@matrix-os/ui/studio-commands";
import { useConnection } from "../stores/connection";
import { matrixClientFor } from "./matrix-client";

/** The Electron Studio host's WS-2 ⌘K host: `registerApiStudioCommands(registerStudioCommand, createDesktopApiCommandHost(navigation))`. */
export function createDesktopApiCommandHost(navigation: StudioNavigation) {
  return createApiCommandHost({
    navigation,
    // Read at call time: the connected computer can change after registration.
    client: () => { const api = useConnection.getState().api; return api ? matrixClientFor(api) : null; },
    notify: (message) => { toast(message); },
  });
}
