// Studio's folder page (`__folder__`, Figma 99.1) is a shared window: Web Desktop and Web Canvas render it too, so
// switching views never sends `__folder__` to AppViewer as a `/files/__folder__` request. Outside Studio there is no
// folder host, so the surface says where folder pages live.
import { createElement } from "react";
import { FOLDER_PAGE_PATH, FolderPageSurface } from "@matrix-os/ui/studio";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";

function WebFolderWindow() {
  return createElement(FolderPageSurface);
}

registerBuiltinSurface(FOLDER_PAGE_PATH, WebFolderWindow);
