"use client";

import { useState } from "react";
import type { FactoryEmployee } from "@matrix-os/contracts/factory/client";
import { ControlTower, controlTowerSelectionKey, type SelectionStorage } from "@matrix-os/ui/control-tower";
import { createShellControlTowerClient } from "./shell-control-tower-client";

const SELECTION_KEY = controlTowerSelectionKey("web");

/** localStorage throws in sandboxed or private contexts; selection then lasts for this mount only. */
function shellSelectionStorage(): SelectionStorage | undefined {
  try {
    return window.localStorage;
  } catch (error: unknown) {
    console.warn("[control-tower] selection storage unavailable:", error instanceof Error ? error.name : typeof error);
    return undefined;
  }
}

function openExternal(url: string): void {
  if (!/^https:\/\//.test(url)) return;
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Opens an employee's computer in a new tab through session routing (`?runtime=<slot>`). */
function openComputer(employee: FactoryEmployee): void {
  const target = new URL(window.location.origin);
  target.searchParams.set("runtime", employee.runtimeSlot);
  window.open(target.toString(), "_blank", "noopener,noreferrer");
}

/**
 * Web Desktop and Web Canvas adapter for the shared Control Tower. Both
 * presentations share one remembered selection, so switching keeps the same
 * tab and run open.
 */
export function ShellControlTower({ active = true, onOpenChat, onOpenWindow }: {
  active?: boolean;
  /** Opens Chat with a starting draft for the factory designer. */
  onOpenChat?: (prompt: string) => void;
  onOpenWindow?: (name: string, path: string) => void;
}) {
  const [client] = useState(() => createShellControlTowerClient());
  const [storage] = useState(() => shellSelectionStorage());
  return <div className="flex h-full min-h-0 flex-col overflow-hidden bg-card" data-slot="shell-control-tower">
    <ControlTower client={client} storage={storage} selectionKey={SELECTION_KEY} active={active}
      onOpenChat={onOpenChat} onOpenComputer={openComputer} onOpenUrl={openExternal}
      onOpenCard={onOpenWindow ? () => onOpenWindow("Chat", "__chat__") : undefined} />
  </div>;
}
