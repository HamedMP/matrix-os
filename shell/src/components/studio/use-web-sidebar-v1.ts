import { useCallback, useMemo, useState } from "react";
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
}

export function useWebSidebarV1({ config, sources, collapsed, filter, patch }: Options) {
  const [selection, onSelect] = useState<StudioSidebarV1Scope>(STUDIO_SIDEBAR_ALL);
  const model = useMemo(() => buildStudioSidebarV1(config, sources, selection, { collapsed, filter }), [config, sources, selection, collapsed, filter]);
  const onPinScope = useCallback((scope: StudioSidebarV1Scope, pinned: boolean) => {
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
  }, [config.pins, patch, sources.computers]);
  const selectedComputer = selection.kind === "computer" ? selection.id : selection.kind === "all" ? undefined : selection.computerId;
  return { model, selection, onSelect, onPinScope, selectedComputer };
}
