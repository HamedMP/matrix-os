// Studio's space, computer and status queue pages (`__space__`, `__computer__`, `__queue__`; Figma 97.3, 97.5, 97.6) are
// shared windows: Web Desktop and Web Canvas render them too, so switching views never sends one to AppViewer as a
// `/files/__space__` request. Outside Studio there is no sidebar host, so each surface says where its page lives.
import { createElement } from "react";
import {
  STUDIO_COMPUTER_PAGE_PATH, STUDIO_QUEUE_PAGE_PATH, STUDIO_SPACE_PAGE_PATH, StudioComputerPageSurface, StudioQueuePageSurface, StudioSpacePageSurface,
} from "@matrix-os/ui/studio";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";

function WebSpacePageWindow() {
  return createElement(StudioSpacePageSurface);
}

function WebComputerPageWindow() {
  return createElement(StudioComputerPageSurface);
}

function WebQueuePageWindow() {
  return createElement(StudioQueuePageSurface);
}

registerBuiltinSurface(STUDIO_SPACE_PAGE_PATH, WebSpacePageWindow);
registerBuiltinSurface(STUDIO_COMPUTER_PAGE_PATH, WebComputerPageWindow);
registerBuiltinSurface(STUDIO_QUEUE_PAGE_PATH, WebQueuePageWindow);
