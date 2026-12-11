import { useCallback, useMemo, useState } from "react";
import type { StudioSpacesController } from "@matrix-os/ui/studio";
import {
  buildStudioSidebarV1, sidebarSpaceId, STUDIO_SIDEBAR_ALL, studioSidebarV1Pin,
  type SidebarModelConfig, type SidebarSources, type StudioSidebarV1Scope,
} from "@matrix-os/ui/studio/model";

interface Options {
  config: SidebarModelConfig;
  sources: SidebarSources;
  collapsed: Readonly<Record<string, boolean>>;
  filter: string;
  patch: (change: Record<string, unknown>) => void;
  ownerSpacesController?: StudioSpacesController;
  onError: (message: string) => void;
}

function pinOwnerSpace(
  controller: StudioSpacesController | undefined, sources: SidebarSources, scope: StudioSidebarV1Scope,
  pinned: boolean, onError: Options["onError"],
): boolean {
  if (scope.kind !== "space" || !scope.id.startsWith("user:")) return false;
  const id = scope.id.slice("user:".length);
  const space = sources.ownerSpaces?.spaces.find((entry) => entry.id === id);
  if (!space) return false;
  const authority = controller?.captureAuthority();
  if (!controller || !authority || pinned === space.pinned) return true;
  const canDispatch = () => controller.captureAuthority() === authority
    && controller.getSnapshot().status === "ready"
    && controller.getSnapshot().spaces.some((entry) => entry.id === id && entry.revision === space.revision && entry.pinned === space.pinned);
  void controller.update({ id, baseRevision: space.revision, pinned }, { canDispatch }).catch((error: unknown) => {
    if (controller.captureAuthority() !== authority || (error instanceof DOMException && error.name === "AbortError")) return;
    onError("Couldn't update this Space pin. Try again.");
    void controller.refresh().catch((refreshError: unknown) => {
      if (controller.captureAuthority() === authority) console.warn("[studio] couldn't refresh Spaces after a pin update:", refreshError instanceof Error ? refreshError.name : "unknown");
    });
  });
  return true;
}

export function useWebSidebarV1({ config, sources, collapsed, filter, patch, ownerSpacesController, onError }: Options) {
  const [selection, onSelect] = useState<StudioSidebarV1Scope>(STUDIO_SIDEBAR_ALL);
  const model = useMemo(() => buildStudioSidebarV1(config, sources, selection, { collapsed, filter }), [config, sources, selection, collapsed, filter]);
  const onPinScope = useCallback((scope: StudioSidebarV1Scope, pinned: boolean) => {
    if (pinOwnerSpace(ownerSpacesController, sources, scope, pinned, onError)) return;
    const pin = studioSidebarV1Pin(scope);
    if (!pin) return;
    const matches = (entry: (typeof config.pins)[number]) => {
      if (entry.kind !== pin.kind) return false;
      if (entry.id === pin.id) return true;
      if (pin.kind === "space") return sidebarSpaceId(entry.id) === pin.id;
      // The old Project slug can only identify a pin while exactly one computer reports it.
      return pin.kind === "project" && entry.id === scope.id
        && sources.computers.filter((computer) => computer.projects.some((project) => project.id === entry.id)).length === 1;
    };
    if (pinned === config.pins.some(matches)) return;
    patch({ pins: pinned ? [...config.pins, pin] : config.pins.filter((entry) => !matches(entry)) });
  }, [config.pins, patch, sources, ownerSpacesController, onError]);
  const selectedComputer = selection.kind === "computer" ? selection.id : selection.kind === "all" ? undefined : selection.computerId;
  return { model, selection, onSelect, onPinScope, selectedComputer };
}
