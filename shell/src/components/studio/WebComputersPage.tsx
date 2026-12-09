"use client";

import { ComputersPage, openComputer, studioHost, type AddComputerChoice, type ComputersPageEntry, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { useConnectionHealth } from "@/hooks/useConnectionHealth";

const ADD_CHOICES: readonly AddComputerChoice[] = ["matrix"];
export const WEB_COMPUTER_ID = "computer:primary";

/**
 * The registered `__computers__` surface on Web Studio (R23). Web reaches the Matrix computer it is served
 * from; This Mac, SSH and WSL need Electron's local engine, so those add choices stay hidden here.
 */
export function WebComputersPage(_props: TabSurfaceProps) {
  const state = useConnectionHealth((s) => s.state);
  const connection = state === "connected" ? "connected" : state === "disconnected" ? "offline" : "reconnecting";
  const computers: ComputersPageEntry[] = [{ id: WEB_COMPUTER_ID, label: "Main computer", kind: "matrix", kindLabel: "Matrix computer", connection }];
  return (
    <ComputersPage
      computers={computers}
      addChoices={ADD_CHOICES}
      onAdd={() => studioHost.host.openSettings("billing")}
      onOpen={(id) => openComputer(id, "Main computer")}
      onReconnect={() => window.location.reload()}
      onRemove={() => undefined}
    />
  );
}
