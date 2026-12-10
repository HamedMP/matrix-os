import { useMemo } from "react";
import { computerIdentityStore, setComputerName, useComputerIdentityState } from "../computers/computer-identity-store.js";
import type { SidebarSources } from "./sidebar-model.js";

/**
 * Hamed 15:3x: computer names are easy to rename. Each host builds one SidebarSources object for the sidebar and the
 * Inbox; the owner's names (fid-harness's identity store) are applied to it here, once, so every row, chip, group and
 * Inbox line names the computer the same way.
 */
export function applyComputerNames<S extends Pick<SidebarSources, "computers">>(sources: S, nameOf: (computerId: string, fallback: string) => string): S {
  let changed = false;
  const computers = sources.computers.map((computer) => {
    const name = nameOf(computer.id, computer.label);
    if (name === computer.label) return computer;
    changed = true;
    return { ...computer, label: name };
  });
  return changed ? { ...sources, computers } : sources;
}

/** `applyComputerNames` against the live identity store; re-derives when a name changes. */
export function useNamedSidebarSources<S extends Pick<SidebarSources, "computers">>(sources: S): S {
  const snapshot = useComputerIdentityState();
  return useMemo(() => applyComputerNames(sources, (id, fallback) => computerIdentityStore.nameOf(id, fallback, snapshot)), [sources, snapshot]);
}

type RenameResult = Awaited<ReturnType<typeof setComputerName>>;
type RenameReason = Extract<RenameResult, { ok: false }>["reason"];

const RENAME_ERRORS: Record<RenameReason, string> = {
  invalid: "Computer names are 1–64 characters, with no control characters.",
  conflict: "That name changed somewhere else. Try again.",
  unsupported: "That computer can't be renamed here yet.",
  failed: "Couldn't rename the computer. Try again.",
};

/**
 * The sidebar's inline computer rename, for both hosts: saves the name and tells the owner (app copy only, never a
 * server reason) when it didn't stick.
 */
export async function renameComputerFromSidebar(
  computerId: string,
  name: string,
  deps: { notify: (message: string) => void; save?: (computerId: string, name: string) => Promise<RenameResult> },
): Promise<void> {
  const save = deps.save ?? setComputerName;
  try {
    const result = await save(computerId, name);
    if (!result.ok) deps.notify(RENAME_ERRORS[result.reason] ?? RENAME_ERRORS.failed);
  } catch (error) {
    console.warn("[studio] computer rename failed", error instanceof Error ? error.name : "unknown");
    deps.notify(RENAME_ERRORS.failed);
  }
}
