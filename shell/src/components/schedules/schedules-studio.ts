import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { useComputerBinding, type ComputerBinding, type ComputerBindingState } from "@matrix-os/ui/computers";
import { registerSchedulesStudio } from "@matrix-os/ui/schedules";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useWebHostedComputerBindingFactory } from "@/components/settings/sections/WebComputerBindingProvider";
import { getGatewayUrl } from "@/lib/gateway";
import { useWindowManager } from "@/hooks/useWindowManager";

let selection: { computerId: string } | undefined;
function documentComputerId() {
  const match = getGatewayUrl().match(/\/~runtime\/([a-z0-9-]+)$/);
  return `computer:${MatrixComputerRuntimeSlotSchema.safeParse(match?.[1]).data ?? "primary"}`;
}

/** Both registry actions read the selection committed by the mounted Studio sidebar. */
export function bindWebSchedulesComputer(computerId: string): () => void {
  const source = { computerId };
  selection = source;
  return () => { if (selection === source) selection = undefined; };
}

export function useWebSchedulesComputer(computerId: string): void {
  useLayoutEffect(() => bindWebSchedulesComputer(computerId), [computerId]);
}

function useWebSchedulesBinding(computerId: string, active: boolean): ComputerBindingState {
  const document = useComputerBinding();
  const factory = useWebHostedComputerBindingFactory();
  const slot = computerId.startsWith("computer:") ? MatrixComputerRuntimeSlotSchema.safeParse(computerId.slice(9)).data : undefined;
  const isDocument = computerId === documentComputerId();
  const target = useMemo(() => active && factory && slot && !isDocument ? { factory, slot, computerId } : null,
    [active, factory, slot, isDocument, computerId]);
  const [result, setResult] = useState<{ target: NonNullable<typeof target>; binding: ComputerBinding | null } | null>(null);
  useEffect(() => {
    if (!target) return;
    const lifetime = new AbortController();
    const settle = (candidate: ComputerBinding | null) => {
      if (lifetime.signal.aborted) return;
      const binding = candidate?.computerId === target.computerId && candidate.target.runtimeSlot === target.slot && !candidate.signal.aborted
        ? candidate : null;
      setResult({ target, binding });
    };
    void target.factory(target.slot, lifetime.signal).then(settle, (error: unknown) => {
      if (lifetime.signal.aborted) return;
      console.warn("[schedules] Selected computer unavailable:", error instanceof Error ? error.name : "UnknownError");
      settle(null);
    });
    return () => lifetime.abort();
  }, [target]);

  if (isDocument) return document;
  if (target && result?.target !== target) return { status: "connecting", computerId };
  if (target && result?.binding && !result.binding.signal.aborted) return { status: "bound", binding: result.binding };
  return { status: "unbound", computerId, reason: "offline" };
}

export function registerSchedulesWebStudio(host: StudioHost): () => void {
  return registerSchedulesStudio(host, {
    selectedComputerId: () => selection && selection.computerId !== "all" ? selection.computerId : documentComputerId(),
    restoredComputerId: documentComputerId,
    useBinding: useWebSchedulesBinding,
    // The Web host's Chat renderer lives on the document runtime.
    supportsRunChat: (binding) => binding.computerId === documentComputerId(),
    closeTab: (tabId) => useWindowManager.getState().closeWindow(tabId),
  });
}
