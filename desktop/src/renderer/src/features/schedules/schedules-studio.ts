import { useLayoutEffect } from "react";
import { registerSchedulesStudio } from "@matrix-os/ui/schedules";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";

let selection: { computerId: string } | undefined;

/** The rail and palette share the computer selected by the mounted Studio sidebar. */
export function bindDesktopSchedulesComputer(computerId: string): () => void {
  const source = { computerId };
  selection = source;
  return () => { if (selection === source) selection = undefined; };
}

export function useDesktopSchedulesComputer(computerId: string): void {
  useLayoutEffect(() => bindDesktopSchedulesComputer(computerId), [computerId]);
}

const connectedComputerId = () => `computer:${useConnection.getState().runtimeSlot ?? "primary"}`;

export function registerSchedulesDesktopStudio(host: StudioHost): () => void {
  return registerSchedulesStudio(host, {
    selectedComputerId: () => selection?.computerId ?? connectedComputerId(),
    supportsRunChat: (binding) => binding.computerId === connectedComputerId(),
    closeTab: (tabId) => useTabs.getState().closeTab(tabId),
  });
}
