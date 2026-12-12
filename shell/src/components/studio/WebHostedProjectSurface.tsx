"use client";

import { useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Folder } from "lucide-react";
import { StudioProjectCheckoutError, type StudioTabRef } from "@matrix-os/contracts/studio";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { Button } from "@matrix-os/ui";
import { EmptyState, StudioProjectPageContext, StudioProjectPageSurface, studioProjectPageRef, type StudioProjectPageHost } from "@matrix-os/ui/studio";
import { useWebHostedComputerBindingFactory } from "@/components/settings/sections/WebComputerBindingProvider";
import { readWebHostedProject } from "./web-hosted-project-readback";
import { WebProjectCheckoutContext, type WebProjectCheckoutOccurrence } from "./web-project-checkout-occurrences";

type HostedProjectRef = Extract<StudioTabRef, { kind: "project" }>;

function BoundProject({ binding, projectRef, computerName, tabId, accepted }: {
  binding: ComputerBinding; projectRef: HostedProjectRef; computerName: string; tabId: string;
  accepted: WebProjectCheckoutOccurrence | undefined;
}) {
  const { computerId, projectId } = projectRef;
  const { ownerId, machineId, runtimeSlot } = binding.target;
  const sameTarget = accepted?.target.ownerId === ownerId && accepted.target.machineId === machineId
    && accepted.target.runtimeSlot === runtimeSlot;
  useEffect(() => { if (!sameTarget) accepted?.retire(); }, [accepted, sameTarget]);
  const host = useMemo<StudioProjectPageHost>(() => ({
    catalog: {
      key: JSON.stringify([binding.target.ownerId, computerId, binding.target.machineId, binding.generation]),
      computerId,
      signal: binding.signal,
      readProject(id, signal) {
        if (id !== projectId) return Promise.reject(new StudioProjectCheckoutError("wrong_target"));
        return readWebHostedProject(binding, { computerId, projectId }, signal);
      },
    },
    computerFor: (id) => id === computerId ? { name: computerName } : null,
    cloneBindingFor: () => null,
    checkoutForTab: (id) => id === tabId && sameTarget ? accepted ?? null : null,
  }), [binding, computerId, projectId, computerName, tabId, sameTarget, accepted]);
  const presentationRef = studioProjectPageRef(projectId, computerId);
  if (!presentationRef) return <EmptyState icon={Folder} title="Project unavailable" />;
  return <StudioProjectPageContext.Provider value={host}>
    <StudioProjectPageSurface tabId={tabId} tabRef={presentationRef} active />
  </StudioProjectPageContext.Provider>;
}

/** Restore only through the ref's exact runtime. A browser-wide route or a cached name grants no read authority. */
export function WebHostedProjectSurface({ projectRef, active, computerName, tabId }: {
  projectRef: HostedProjectRef; active: boolean; computerName: string; tabId: string;
}) {
  const factory = useWebHostedComputerBindingFactory();
  const { computerId, projectId } = projectRef;
  const accepted = useContext(WebProjectCheckoutContext).get(tabId);
  const selection = accepted?.signal;
  const [attempt, setAttempt] = useState(0);
  // An accepted open can replace a checkout in the same window and runtime slot. Read that selection anew.
  const target = useMemo(() => active && factory ? { factory, computerId, projectId, attempt, selection } : null,
    [active, factory, computerId, projectId, attempt, selection]);
  const [result, setResult] = useState<{ target: NonNullable<typeof target>; binding: ComputerBinding | null } | null>(null);
  useEffect(() => {
    if (!target) return;
    const lifetime = new AbortController();
    const settle = (candidate: ComputerBinding | null) => {
      if (lifetime.signal.aborted) return;
      const binding = candidate?.computerId === target.computerId && !candidate.signal.aborted ? candidate : null;
      setResult({ target, binding });
    };
    void target.factory(target.computerId.slice("computer:".length), lifetime.signal).then(settle, (error: unknown) => {
      if (lifetime.signal.aborted) return;
      console.warn("[studio] Project computer unavailable:", error instanceof Error ? error.name : "UnknownError");
      settle(null);
    });
    return () => lifetime.abort();
  }, [target]);

  const binding = result?.target === target ? result?.binding : null;
  const signal = binding?.signal;
  const subscribe = useCallback((listener: () => void) => {
    signal?.addEventListener("abort", listener, { once: true });
    return () => signal?.removeEventListener("abort", listener);
  }, [signal]);
  const retired = useSyncExternalStore(subscribe, () => signal?.aborted === true, () => false);
  if (!active) return null;
  if (target && result?.target !== target) return <p className="st-project-load" role="status">Loading Project…</p>;
  if (!binding || retired) return <EmptyState icon={Folder} title="Project unavailable" actions={factory
    ? <Button tone="studio" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Retry</Button> : undefined} />;
  return <BoundProject binding={binding} projectRef={projectRef} computerName={computerName} tabId={tabId} accepted={accepted} />;
}
