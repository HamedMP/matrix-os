// Studio's Inbox tab (`__inbox__`, Figma 97.9) is a shared window: Web Desktop and Web Canvas render it too, so
// switching views never sends `__inbox__` to AppViewer as a `/files/__inbox__` request. Outside Studio there is no
// host data, so the surface says where the Inbox lives.
import { createElement } from "react";
import { STUDIO_INBOX_PATH, StudioInboxSurface } from "@matrix-os/ui/studio";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";

function WebInboxWindow() {
  return createElement(StudioInboxSurface);
}

registerBuiltinSurface(STUDIO_INBOX_PATH, WebInboxWindow);
