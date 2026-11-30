"use client";

import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import type { FactoryEmployee, FactoryRun } from "@matrix-os/contracts/factory/client";
import { ControlTower, controlTowerSelectionKey, type SelectionStorage } from "@matrix-os/ui/control-tower";
import { createShellControlTowerClient, isEmployeeComputerRoute, openEmployeeComputer, openRunCardChat } from "./shell-control-tower-client";

const SELECTION_KEY = controlTowerSelectionKey("web");

/** Development only: `?ct-demo=1` shows sample data. The import sits behind the build-time NODE_ENV check, so production bundles drop it. */
const ControlTowerDemo = process.env.NODE_ENV !== "production" ? lazy(() => import("./ControlTowerDemo")) : null;

function demoRequested(): boolean {
  return ControlTowerDemo !== null && new URLSearchParams(window.location.search).get("ct-demo") === "1";
}
const noSubscription = () => () => {};
/** The server render never shows demo data, so hydration matches; the client reads the flag after. */
const serverDemo = () => false;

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

/** Opens an employee's computer in a new tab on its explicit computer route. */
function openComputer(employee: FactoryEmployee): void {
  void openEmployeeComputer(employee.runtimeSlot);
}

/**
 * Web Desktop and Web Canvas adapter for the shared Control Tower. Both
 * presentations share one remembered selection, so switching keeps the same
 * tab and run open.
 */
export function ShellControlTower({ active = true, onOpenChat, onOpenCardChat }: {
  active?: boolean;
  /**
   * Opens Chat with a starting draft for the factory designer. The factory files
   * live on the main computer, so Open Chat and Edit in Chat are disabled while
   * the shell shows an employee's computer, whose Chat cannot change them.
   */
  onOpenChat?: (prompt: string) => void;
  /**
   * Selects a run's card chat, then opens Chat; omitted, Open card is disabled.
   * Card chats live on the main computer, so Open card is also disabled while the
   * shell shows an employee's computer, whose Chat cannot load them.
   */
  onOpenCardChat?: (chatId: string) => void;
}) {
  const [client] = useState(() => createShellControlTowerClient());
  const [onMainComputer] = useState(() => !isEmployeeComputerRoute());
  const openChat = onMainComputer ? onOpenChat : undefined;
  const onOpenCard = onOpenCardChat && onMainComputer ? (run: FactoryRun) => { void openRunCardChat(client, run, onOpenCardChat); } : undefined;
  const [storage] = useState(() => shellSelectionStorage());
  const demo = useSyncExternalStore(noSubscription, demoRequested, serverDemo);
  if (demo && ControlTowerDemo) {
    return <div className="flex h-full min-h-0 flex-col overflow-hidden bg-card" data-slot="shell-control-tower">
      <Suspense fallback={null}>
        <ControlTowerDemo active={active} onOpenChat={onOpenChat} onOpenComputer={openComputer} onOpenUrl={openExternal} onOpenCard={onOpenCard} />
      </Suspense>
    </div>;
  }
  return <div className="flex h-full min-h-0 flex-col overflow-hidden bg-card" data-slot="shell-control-tower">
    <ControlTower client={client} storage={storage} selectionKey={SELECTION_KEY} active={active}
      onOpenChat={openChat} onOpenComputer={openComputer} onOpenUrl={openExternal}
      onOpenCard={onOpenCard} />
  </div>;
}
