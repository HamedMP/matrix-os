import { CLIENT_VIEW_MODES, type ClientViewMode } from "#studio/view-list";

/**
 * The one gate every Studio host view launch goes through: switcher, keyboard, launcher destinations,
 * saved-view restore and deep links. Same contract as WS-2's `resolveLaunchView(list, requested)`: a
 * request that may not open falls back to Studio with a reason. On top of WS-2's checks, a host can open
 * only the views it can render (`CLIENT_VIEW_MODES`), so an unregistered or third-party id is refused
 * until it has a renderer.
 */
// swarm-stub: resolveLaunchView from WS-2 (@matrix-os/contracts/view-registry). Swap the body for
// `resolveLaunchView(list, requested)` intersected with CLIENT_VIEW_MODES once WS-2 lands on main.
export type StudioViewLaunchRefusal = "killed" | "crashed" | "disabled" | "missing";

export interface StudioLaunchableView {
  id: string;
  state?: string;
  enabled?: boolean;
}

export const DEFAULT_STUDIO_LAUNCH_VIEW: ClientViewMode = "studio";

export function resolveStudioViewLaunch(
  list: { items: readonly StudioLaunchableView[] } | null,
  requested: unknown,
): { id: ClientViewMode; refused: StudioViewLaunchRefusal | null } {
  const id = typeof requested === "string" ? requested.trim().toLowerCase() : "";
  const renderable = (CLIENT_VIEW_MODES as readonly string[]).includes(id) ? (id as ClientViewMode) : null;
  if (!renderable) return { id: DEFAULT_STUDIO_LAUNCH_VIEW, refused: "missing" };
  if (list === null) return { id: renderable, refused: null };
  const view = list.items.find((item) => item.id === renderable);
  if (!view) return { id: DEFAULT_STUDIO_LAUNCH_VIEW, refused: renderable === DEFAULT_STUDIO_LAUNCH_VIEW ? null : "missing" };
  if (view.state === "killed") return { id: DEFAULT_STUDIO_LAUNCH_VIEW, refused: "killed" };
  if (view.state === "crashed") return { id: DEFAULT_STUDIO_LAUNCH_VIEW, refused: "crashed" };
  if (view.enabled === false) return { id: DEFAULT_STUDIO_LAUNCH_VIEW, refused: "disabled" };
  return { id: renderable, refused: null };
}
