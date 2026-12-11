"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Folder } from "lucide-react";
import { z } from "zod/v4";
import { StudioProjectCheckoutError, StudioProjectSchema, matchStudioProjectCheckout, type StudioTabRef } from "@matrix-os/contracts/studio";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { Button } from "@matrix-os/ui";
import { EmptyState, StudioProjectPageContext, StudioProjectPageSurface, studioProjectPageRef, type StudioProjectPageHost } from "@matrix-os/ui/studio";
import { useWebHostedComputerBindingFactory } from "@/components/settings/sections/WebComputerBindingProvider";

type HostedProjectRef = Extract<StudioTabRef, { kind: "project" }>;
const Readback = z.strictObject({ project: StudioProjectSchema });
const READ_TIMEOUT_MS = 10_000;

async function readHostedProject(binding: ComputerBinding, ref: HostedProjectRef, signal?: AbortSignal) {
  const { computerId, projectId } = ref;
  if (binding.computerId !== computerId || computerId !== `computer:${binding.target.runtimeSlot}`) {
    throw new StudioProjectCheckoutError("wrong_target");
  }
  const lifetime = AbortSignal.any([binding.signal, AbortSignal.timeout(READ_TIMEOUT_MS), ...(signal ? [signal] : [])]);
  lifetime.throwIfAborted();
  const response = await binding.request(`/api/projects/${encodeURIComponent(projectId)}/studio-checkout`, {
    expectedTarget: true, signal: lifetime, timeoutMs: READ_TIMEOUT_MS,
  });
  if (!response.ok) throw new StudioProjectCheckoutError(response.status === 404 ? "not_found" : "unavailable");
  const payload: unknown = await response.json();
  lifetime.throwIfAborted();
  const project = Readback.safeParse(payload).data?.project;
  const checkout = project?.checkouts[0];
  const target = project?.targets[0]?.state;
  if (!project || project.projectId !== projectId || project.checkouts.length !== 1 || project.targets.length !== 1
    || target?.status !== "ready" || target.checkouts.length !== 1
    || !checkout || checkout.runtimeProjectId !== projectId || !matchStudioProjectCheckout(computerId, checkout, project)) {
    throw new StudioProjectCheckoutError("wrong_target");
  }
  return project;
}

function BoundProject({ binding, projectRef, computerName, tabId }: {
  binding: ComputerBinding; projectRef: HostedProjectRef; computerName: string; tabId: string;
}) {
  const { computerId, projectId } = projectRef;
  const host = useMemo<StudioProjectPageHost>(() => ({
    catalog: {
      key: JSON.stringify([binding.target.ownerId, computerId, binding.target.machineId, binding.generation]),
      signal: binding.signal,
      readProject(id, signal) {
        if (id !== projectId) return Promise.reject(new StudioProjectCheckoutError("wrong_target"));
        return readHostedProject(binding, { kind: "project", computerId, projectId }, signal);
      },
    },
    computerFor: (id) => id === computerId ? { name: computerName } : null,
    cloneBindingFor: () => null,
  }), [binding, computerId, projectId, computerName]);
  // The shared renderer's page ref identifies its input. The catalog above supplies the runtime authority.
  const presentationRef = studioProjectPageRef(projectId);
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
  const [attempt, setAttempt] = useState(0);
  const target = useMemo(() => active && factory ? { factory, computerId, projectId, attempt } : null,
    [active, factory, computerId, projectId, attempt]);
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
  return <BoundProject binding={binding} projectRef={projectRef} computerName={computerName} tabId={tabId} />;
}
