import { Share2 } from "lucide-react";
import { registerTabSurface, tabSurfaces } from "../registry/registries.js";
import { StudioSharedSurface } from "./StudioShared.js";

/** The registered surface id for every `{ kind: "shared" }` tab (spec 2789 §19). */
export const STUDIO_SHARED_SURFACE_ID = "shared";

/** Registers the shared-item tab surface for kind "shared" on the Team rail (useFollowTabRail selects Team). Idempotent. */
export function registerStudioSharedSurface(): void {
  if (tabSurfaces.get(STUDIO_SHARED_SURFACE_ID)) return;
  registerTabSurface({ id: STUDIO_SHARED_SURFACE_ID, kind: "shared", title: "Shared item", icon: Share2, railId: "team", component: StudioSharedSurface });
}
