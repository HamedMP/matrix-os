import { Layers, ListTodo, Monitor } from "lucide-react";
import { registerTabSurface, tabSurfaces } from "../registry/registries.js";
import { STUDIO_COMPUTER_PAGE_PATH, STUDIO_QUEUE_PAGE_PATH, STUDIO_SPACE_PAGE_PATH } from "./scope-page-open.js";
import { StudioComputerPageSurface, StudioSpacePageSurface } from "./scope-page-surfaces.js";
import { StudioQueuePageSurface } from "./StudioQueuePage.js";

/**
 * Registers the space, computer and status queue page surfaces (`__space__`, `__computer__`, `__queue__`; Figma 97.3,
 * 97.5, 97.6). Idempotent.
 */
export function registerStudioScopePageSurfaces(): void {
  if (!tabSurfaces.get(`builtin:${STUDIO_SPACE_PAGE_PATH}`)) {
    registerTabSurface({ id: `builtin:${STUDIO_SPACE_PAGE_PATH}`, kind: "builtin", path: STUDIO_SPACE_PAGE_PATH, title: "Space", icon: Layers, component: StudioSpacePageSurface });
  }
  if (!tabSurfaces.get(`builtin:${STUDIO_COMPUTER_PAGE_PATH}`)) {
    registerTabSurface({ id: `builtin:${STUDIO_COMPUTER_PAGE_PATH}`, kind: "builtin", path: STUDIO_COMPUTER_PAGE_PATH, title: "Computer", icon: Monitor, component: StudioComputerPageSurface });
  }
  if (!tabSurfaces.get(`builtin:${STUDIO_QUEUE_PAGE_PATH}`)) {
    registerTabSurface({ id: `builtin:${STUDIO_QUEUE_PAGE_PATH}`, kind: "builtin", path: STUDIO_QUEUE_PAGE_PATH, title: "Status", icon: ListTodo, component: StudioQueuePageSurface });
  }
}
