import { toast } from "sonner";
import { createApiCommandHost, type StudioNavigation } from "@matrix-os/ui/studio-commands";
import { getShellMatrixClient } from "./matrix-client";

/** The Web Studio host's WS-2 ⌘K host: `registerApiStudioCommands(registerStudioCommand, createShellApiCommandHost(navigation))`. */
export function createShellApiCommandHost(navigation: StudioNavigation) {
  return createApiCommandHost({ navigation, client: getShellMatrixClient, notify: (message) => { toast(message); } });
}
