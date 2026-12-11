import { useEffect, useMemo, useState } from "react";
import type { MatrixComputer } from "@matrix-os/contracts";
import { StudioComputerIdSchema, displayComputerName } from "@matrix-os/contracts/studio";
import { currentDocumentSlot } from "@/lib/agent-terminal-open";
import { getShellMatrixClient } from "@/lib/matrix-client";

export interface WebAccountComputer { id: string; label: string }

/**
 * The account's Matrix computers as Inbox filter choices: this document's slot is Web Studio's own computer id (as the
 * sidebar names it), every other slot `computer:<slot>`. A slot the Studio id rule refuses is left out.
 */
export function webAccountComputers(items: readonly { runtimeSlot: string; label: string }[], currentSlot: string, thisComputerId: string): WebAccountComputer[] {
  return items.flatMap((item) => {
    if (item.runtimeSlot === currentSlot) return [{ id: thisComputerId, label: displayComputerName(item.label) }];
    const id = StudioComputerIdSchema.safeParse(`computer:${item.runtimeSlot}`);
    return id.success ? [{ id: id.data, label: displayComputerName(item.label) }] : [];
  });
}

const NO_COMPUTERS: readonly MatrixComputer[] = [];

/** Load the existing authorized account inventory without aliasing its canonical runtime slots. */
export function useWebAccountComputerInventory(authorityKey: string): readonly MatrixComputer[] {
  const [inventory, setInventory] = useState<{ authorityKey: string; computers: readonly MatrixComputer[] }>();
  useEffect(() => {
    const controller = new AbortController();
    getShellMatrixClient().computers.list({}, { signal: controller.signal }).then(
      (page) => { if (!controller.signal.aborted) setInventory({ authorityKey, computers: page.items }); },
      (error: unknown) => { if (!controller.signal.aborted) console.warn("[studio] account computers unavailable:", error instanceof Error ? error.name : "UnknownError"); },
    );
    return () => controller.abort();
  }, [authorityKey]);
  return inventory?.authorityKey === authorityKey ? inventory.computers : NO_COMPUTERS;
}

/** The Inbox uses the document's logical computer id for compatibility with its sidebar sources. */
export function useWebAccountComputers(thisComputerId: string, authorityKey = ""): readonly WebAccountComputer[] {
  const inventory = useWebAccountComputerInventory(authorityKey);
  const slot = currentDocumentSlot();
  return useMemo(() => webAccountComputers(inventory, slot, thisComputerId), [inventory, slot, thisComputerId]);
}
