import { useEffect, useEffectEvent, useState } from "react";
import type { FilesComputer, FilesProjectRef } from "./files-provider";
import type { FilesListingState } from "./use-files-listing";

interface Location { computerId: string; path: string }

/**
 * A folder another surface asked Files to show. With `action: "new-folder"` (Studio's New… › New folder,
 * Figma L7.1) Files goes to the project's folder on that computer, or `location` when there is no project
 * or the computer can't place it, and starts the inline New folder there.
 */
export interface FilesExplorerRequest {
  location: Location;
  project?: FilesProjectRef | null;
  action?: "new-folder";
}

type Pending =
  | { phase: "resolving"; request: FilesExplorerRequest }
  | { phase: "navigating" | "loading"; target: Location };

const same = (a: Location, b: Location) => a.computerId === b.computerId && a.path === b.path;

/**
 * Runs a New folder request: resolve the folder (files-location), go there, wait for that folder's own
 * listing (it reloads after every move, so a loading pass always comes first), then create "untitled
 * folder" in rename. A failed listing drops the request; nothing is created.
 */
export function useNewFolderRequest(options: {
  computers: readonly FilesComputer[];
  location: Location;
  listing: FilesListingState["status"];
  go: (next: Location) => void;
  refresh: () => void;
  newFolder: (() => void) | null;
}): (request: FilesExplorerRequest) => void {
  const { computers, location, listing } = options;
  const [pending, setPending] = useState<Pending | null>(null);

  const resolve = useEffectEvent(async (request: FilesExplorerRequest, signal: AbortSignal) => {
    const provider = computers.find((candidate) => candidate.id === request.location.computerId)?.provider;
    let root: string | null = null;
    if (request.project && provider?.projectRoot) {
      try {
        root = await provider.projectRoot(request.project, signal);
      } catch (error: unknown) {
        if (signal.aborted) return;
        console.warn("[files] New folder: project lookup failed:", error instanceof Error ? error.name : "UnknownError");
      }
    }
    if (signal.aborted) return;
    const target = { computerId: request.location.computerId, path: root ?? request.location.path };
    // Already here: reload, so this folder's listing passes through loading like any move.
    if (same(target, location)) options.refresh();
    else options.go(target);
    setPending({ phase: "navigating", target });
  });
  const create = useEffectEvent(() => options.newFolder?.());

  useEffect(() => {
    if (pending?.phase !== "resolving") return;
    const controller = new AbortController();
    void resolve(pending.request, controller.signal);
    return () => controller.abort();
  }, [pending]);

  // This folder's listing started over (adjusting state while rendering, not in an effect).
  if (pending?.phase === "navigating" && same(pending.target, location) && listing === "loading") {
    setPending({ phase: "loading", target: pending.target });
  }

  useEffect(() => {
    if (pending?.phase !== "loading" || !same(pending.target, location)) return;
    if (listing === "error") setPending(null);
    else if (listing === "ready") {
      setPending(null);
      create();
    }
  }, [pending, location, listing]);

  return (request) => setPending({ phase: "resolving", request });
}
