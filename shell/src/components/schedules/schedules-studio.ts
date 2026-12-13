import { useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import {
  ComputerBindingContext, useComputerBinding, type ComputerBinding, type ComputerBindingSource, type ComputerBindingState,
} from "@matrix-os/ui/computers";
import { registerSchedulesStudio } from "@matrix-os/ui/schedules";
import type { StudioHost } from "@matrix-os/ui/studio";
import { useWebHostedComputerBindingFactory } from "@/components/settings/sections/WebComputerBindingProvider";
import { getWebDocumentBinding } from "@/lib/web-terminal-binding";
import { useWindowManager } from "@/hooks/useWindowManager";

let selection: { computerId: string; document: ComputerBindingSource | null } | undefined;

function currentDocumentBinding() {
  const snapshot = selection?.document?.current();
  return snapshot ? getWebDocumentBinding(snapshot) : null;
}

/** Both registry actions read the selection committed by the mounted Studio sidebar. */
export function bindWebSchedulesComputer(computerId: string, document: ComputerBindingSource | null): () => void {
  const source = { computerId, document };
  selection = source;
  return () => { if (selection === source) selection = undefined; };
}

export function useWebSchedulesComputer(computerId: string): void {
  const document = useContext(ComputerBindingContext);
  useLayoutEffect(() => bindWebSchedulesComputer(computerId, document), [computerId, document]);
}

function useWebSchedulesBinding(computerId: string, active: boolean): ComputerBindingState {
  const document = useComputerBinding();
  const factory = useWebHostedComputerBindingFactory();
  const slot = computerId.startsWith("computer:") ? MatrixComputerRuntimeSlotSchema.safeParse(computerId.slice(9)).data : undefined;
  const verifiedDocument = getWebDocumentBinding(document);
  const [documentTabId, setDocumentTabId] = useState<string | null>(null);
  // A tab opened on the document must not become a remote tab if the document switches computers.
  const isDocument = verifiedDocument?.computerId === computerId || documentTabId === computerId;
  const nextDocumentTabId = isDocument ? computerId : null;
  if (nextDocumentTabId !== documentTabId) setDocumentTabId(nextDocumentTabId);
  const target = useMemo(() => active && factory && slot && verifiedDocument && !isDocument
    ? { factory, slot, computerId } : null,
    [active, factory, slot, verifiedDocument, isDocument, computerId]);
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

  if (document.status !== "bound") return document;
  if (verifiedDocument && isDocument) return document;
  if (target && result?.target !== target) return { status: "connecting", computerId };
  if (target && result?.binding && !result.binding.signal.aborted) return { status: "bound", binding: result.binding };
  return { status: "unbound", computerId, reason: "offline" };
}

function useWebRestoredSchedulesBinding(): ComputerBindingState {
  const document = useComputerBinding();
  if (document.status !== "bound" || getWebDocumentBinding(document)) return document;
  return { status: "unbound", computerId: "local", reason: "offline" };
}

export function registerSchedulesWebStudio(host: StudioHost): () => void {
  return registerSchedulesStudio(host, {
    selectedComputerId: () => {
      const current = currentDocumentBinding();
      if (!current) return null;
      return selection && selection.computerId !== "all" ? selection.computerId : current.computerId;
    },
    useRestoredBinding: useWebRestoredSchedulesBinding,
    useBinding: useWebSchedulesBinding,
    // The Web host's Chat renderer lives on the document runtime.
    supportsRunChat: (binding) => currentDocumentBinding() === binding,
    closeTab: (tabId) => useWindowManager.getState().closeWindow(tabId),
  });
}
