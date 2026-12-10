import { useEffect, useState } from "react";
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

const NONE: readonly WebAccountComputer[] = [];

/**
 * Every Matrix computer on the account (the authorized inventory, `computers.list`), read once per mount, for the
 * Inbox's computer filter (lead: QA has Main + QA Laptop). A failed read lists none; the sidebar's computers remain.
 */
export function useWebAccountComputers(thisComputerId: string): readonly WebAccountComputer[] {
  const [computers, setComputers] = useState<readonly WebAccountComputer[]>(NONE);
  useEffect(() => {
    const controller = new AbortController();
    getShellMatrixClient().computers.list({}, { signal: controller.signal }).then(
      (page) => { if (!controller.signal.aborted) setComputers(webAccountComputers(page.items, currentDocumentSlot(), thisComputerId)); },
      (error: unknown) => { if (!controller.signal.aborted) console.warn("[studio] account computers unavailable:", error instanceof Error ? error.name : "UnknownError"); },
    );
    return () => controller.abort();
  }, [thisComputerId]);
  return computers;
}
