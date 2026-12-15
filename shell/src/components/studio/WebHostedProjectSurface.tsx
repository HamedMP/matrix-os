"use client";

import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { StudioProjectPageContext, studioProjectPageId,
  type StudioProjectPageHost, type TabSurfaceProps } from "@matrix-os/ui/studio";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { useWebHostedComputerBindingFactory, useWebHostedComputerInventory } from "@/components/settings/sections/WebComputerBindingProvider";
import { readWebHostedProject } from "./web-hosted-project-readback";
import { WebHostedProjectComputersContext, WebProjectCheckoutContext } from "./web-project-checkout-occurrences";

function sameTarget(a: ComputerBinding["target"], b: ComputerBinding["target"]) {
  return a.ownerId === b.ownerId && a.machineId === b.machineId && a.runtimeSlot === b.runtimeSlot;
}

export function WebHostedProjectScope({ tabId, tabRef, children }: Pick<TabSurfaceProps, "tabId" | "tabRef"> & { children: ReactNode }) {
  const occurrences = useContext(WebProjectCheckoutContext);
  const computers = useContext(WebHostedProjectComputersContext);
  const inventory = useWebHostedComputerInventory();
  const factory = useWebHostedComputerBindingFactory();
  const occurrence = occurrences.get(tabId);
  const computerId = tabRef.computerId;
  const projectId = studioProjectPageId(tabRef);
  const target = useMemo(() => inventory && factory && projectId && computerId.startsWith("computer:")
    ? { factory, ownerId: inventory.ownerId, computerId, expected: occurrence?.target, occurrenceSignal: occurrence?.signal }
    : null, [inventory, factory, projectId, computerId, occurrence]);
  const [result, setResult] = useState<{ target: NonNullable<typeof target>; binding: ComputerBinding | null } | null>(null);
  useEffect(() => {
    if (!target) return;
    const lifetime = new AbortController();
    const signal = target.occurrenceSignal ? AbortSignal.any([lifetime.signal, target.occurrenceSignal]) : lifetime.signal;
    const slot = target.computerId.slice("computer:".length);
    function settle(candidate: ComputerBinding | null) {
      if (signal.aborted || !target) return;
      const verified = candidate?.computerId === target.computerId && candidate.target.ownerId === target.ownerId
        && candidate.target.runtimeSlot === slot && !candidate.signal.aborted && (!target.expected || sameTarget(candidate.target, target.expected));
      setResult({ target, binding: verified ? candidate : null });
    }
    void target.factory(slot, signal).then(settle, (error: unknown) => {
      if (signal.aborted) return;
      console.warn("[studio-projects] Checkout computer unavailable", error instanceof Error ? error.name : "UnknownError");
      settle(null);
    });
    return () => lifetime.abort();
  }, [target]);
  const binding = result?.target === target ? result.binding : null;
  const catalog = useMemo<StudioProjectPageHost["catalog"]>(() => binding && !binding.signal.aborted ? {
    key: `${binding.computerId}:${binding.generation}`,
    computerId,
    signal: binding.signal,
    readProject: (id, signal) => readWebHostedProject(binding, id, signal ?? binding.signal),
  } : null, [binding, computerId]);
  const host = useMemo<StudioProjectPageHost>(() => ({
    catalog,
    computerFor: (id) => computers.find(({ computerId }) => computerId === id) ?? null,
    checkoutForTab: (id) => id === tabId && occurrence && !occurrence.signal.aborted ? occurrence : null,
    cloneBindingFor: () => null,
  }), [catalog, computers, occurrence, tabId]);
  if (target && result?.target !== target) return <p role="status" className="st-project-load">Loading checkout</p>;
  return <StudioProjectPageContext.Provider value={host}>{children}</StudioProjectPageContext.Provider>;
}
