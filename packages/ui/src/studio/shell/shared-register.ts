import { Share2 } from "lucide-react";
import { registerTabSurface, tabSurfaces } from "../registry/registries.js";
import { STUDIO_SHARED_PATH } from "./shared-open.js";
import { StudioSharedSurface } from "./StudioShared.js";

/** Registers the shared-item tab surface (`__shared__`, spec 2789 §19) on the Team rail. Idempotent. */
export function registerStudioSharedSurface(): void {
  if (tabSurfaces.get(`builtin:${STUDIO_SHARED_PATH}`)) return;
  registerTabSurface({ id: `builtin:${STUDIO_SHARED_PATH}`, kind: "builtin", path: STUDIO_SHARED_PATH, title: "Shared item", icon: Share2, railId: "team", component: StudioSharedSurface });
}
