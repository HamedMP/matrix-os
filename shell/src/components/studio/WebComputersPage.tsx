"use client";

import { ComputersPage, openComputer, studioHost, type AddComputerChoice, type ComputersPageEntry, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { COMPUTE_NODES_FLAG, useComputeNodePageEntries } from "@matrix-os/ui/compute-onboarding";
import { useConnectionHealth } from "@/hooks/useConnectionHealth";
import { useShellFlagLookup } from "./use-shell-studio-flags";

const ADD_CHOICES: readonly AddComputerChoice[] = ["matrix"];
export const WEB_COMPUTER_ID = "computer:primary";

/**
 * The registered `__computers__` surface on Web Studio (R23). Web reaches the Matrix computer it is served
 * from; This computer, SSH and WSL need Electron's local engine, so those add choices stay hidden here.
 */
export function WebComputersPage(_props: TabSurfaceProps) {
  const state = useConnectionHealth((s) => s.state);
  const connection = state === "connected" ? "connected" : state === "disconnected" ? "offline" : "reconnecting";
  // Paired machines come from the sidebar's own source and flag, so both count the same computers.
  const nodes = useComputeNodePageEntries({ enabled: useShellFlagLookup()(COMPUTE_NODES_FLAG) });
  const computers: ComputersPageEntry[] = [{ id: WEB_COMPUTER_ID, label: "Main computer", kind: "matrix", kindLabel: "Matrix computer", connection }, ...nodes];
  return (
    <ComputersPage
      computers={computers}
      addChoices={ADD_CHOICES}
      onAdd={() => studioHost.host.openSettings("billing")}
      onOpen={(id) => openComputer(id, computers.find((entry) => entry.id === id)?.label ?? "Main computer")}
      // Reloading reconnects this page's own computer; a paired machine reconnects on its side (matrix-node).
      onReconnect={(id) => { if (id === WEB_COMPUTER_ID) window.location.reload(); }}
      onRemove={() => undefined}
    />
  );
}
