// Studio's shared-item tab (`__shared__`, spec 2789 §19) is a shared window: Web Desktop and Web Canvas render it too, so
// switching views never sends `__shared__` to AppViewer as a `/files/__shared__` request. Outside Studio there is no
// re-authorizing host, so the surface says where shared items open and shows nothing of the item.
import { createElement } from "react";
import { STUDIO_SHARED_PATH, StudioSharedSurface } from "@matrix-os/ui/studio";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";

function WebSharedWindow() {
  return createElement(StudioSharedSurface);
}

registerBuiltinSurface(STUDIO_SHARED_PATH, WebSharedWindow);
