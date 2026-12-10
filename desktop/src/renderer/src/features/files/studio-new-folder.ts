import { registerFilesNewFolderAction } from "@matrix-os/ui/files-explorer";
import { toast } from "sonner";
import { FILES_WORKSPACE_TAB_SPEC, useTabs } from "../../stores/tabs";

/**
 * L7.1 New… › New folder on Electron Desktop: Files is the native Files tab (Studio's builtin
 * `__file-browser__` isn't a Files tab here). Ws9NativeFiles claims the request when it shows.
 */
export function registerDesktopFilesNewFolder(): () => void {
  return registerFilesNewFolderAction({ openFiles: () => useTabs.getState().openTab(FILES_WORKSPACE_TAB_SPEC), notify: (message) => toast.error(message) });
}
