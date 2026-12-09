"use client";

import { useEffect, useState } from "react";
import type { CanonicalProviderCatalog, MatrixComputerList } from "@matrix-os/contracts";
import { matrixComputerAvailabilityLabel } from "@matrix-os/contracts";
import { ChatRunOnControl, chatRunOnHarnessLabels } from "@matrix-os/ui";
import { subscribeComputersChanged } from "@/lib/computers-changed";
import { getGatewayUrl } from "@/lib/gateway";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { loadWebComputers, openWebComputer } from "@/lib/web-computer-inventory";

/**
 * Web Studio's Run on (Figma 93.5) in the composer context row: the owner's computers from the same inventory as the
 * Web computer menu. Choosing another computer (new or empty chat only) opens it, which starts the new chat there.
 */
export function WebRunOnControl({ chatStarted, catalog, currentLabel }: {
  chatStarted: boolean;
  catalog: CanonicalProviderCatalog | null | undefined;
  currentLabel?: string;
}) {
  const gateway = getGatewayUrl();
  const [state, setState] = useState<{ inventory: MatrixComputerList; slot: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => subscribeComputersChanged(() => setRefresh((value) => value + 1)), []);
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- Same bounded, validated inventory read as the Web computer menu: a 10s deadline, abort on cleanup, late responses discarded.
  useEffect(() => {
    const controller = new AbortController();
    void loadWebComputers(gateway, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])).then((next) => {
      if (!controller.signal.aborted) setState(next);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) console.warn("[chat] Run on inventory unavailable:", error instanceof Error ? error.name : typeof error);
    });
    return () => controller.abort();
  }, [gateway, refresh]);
  const harnesses = chatRunOnHarnessLabels(catalog);
  const items = state?.inventory.items ?? [];
  const choices = items.map((computer) => ({
    id: `computer:${computer.runtimeSlot}`,
    name: computer.label,
    harnesses: computer.runtimeSlot === state?.slot ? harnesses : [],
    ...(computer.availability === "available" ? {} : { unavailableReason: matrixComputerAvailabilityLabel(computer) }),
  }));
  return (
    <ChatRunOnControl computers={choices} chatStarted={chatStarted} menuZIndex={SHELL_Z_INDEX.popover}
      {...(state ? { currentId: `computer:${state.slot}` } : {})} {...(currentLabel ? { currentLabel } : {})}
      onSelect={(id) => {
        const computer = items.find((candidate) => `computer:${candidate.runtimeSlot}` === id);
        if (computer) openWebComputer(computer.gatewayPath);
      }} />
  );
}
