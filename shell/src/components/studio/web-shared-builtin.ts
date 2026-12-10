// Studio's shared-item tabs (`{ kind: "shared" }`, spec 2789 §19) are Web windows whose path encodes the ref
// (`__shared__:kind=…`, web-shared-window.ts). Web Desktop and Web Canvas show those windows too, so the path base is
// registered here: a view switch never sends it to AppViewer as a `/files/__shared__:…` request. Outside Studio there is
// no re-authorizing host, so the surface says where shared items open and shows nothing of the item. This is a window
// registration only; Studio's builtin `__shared__` tab surface is retired.
import { createElement } from "react";
import { STUDIO_SHARED_WINDOW_PATH, StudioSharedSurface } from "@matrix-os/ui/studio";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";

function WebSharedWindow() {
  return createElement(StudioSharedSurface);
}

registerBuiltinSurface(STUDIO_SHARED_WINDOW_PATH, WebSharedWindow);
