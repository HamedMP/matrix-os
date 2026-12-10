import { useEffect, useEffectEvent, useRef, useState } from "react";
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
  | { phase: "go" | "navigating" | "loading" | "create"; target: Location };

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
    setPending({ phase: "go", target: { computerId: request.location.computerId, path: root ?? request.location.path } });
  });
  const create = useEffectEvent(() => options.newFolder?.());

  useEffect(() => {
    if (pending?.phase !== "resolving") return;
    const controller = new AbortController();
    void resolve(pending.request, controller.signal);
    return () => controller.abort();
  }, [pending]);

  // Move there while rendering (go and refresh are this component's own state). Already here: reload, so this
  // folder's listing passes through loading like any move.
  if (pending?.phase === "go") {
    if (same(pending.target, location)) options.refresh();
    else options.go(pending.target);
    setPending({ phase: "navigating", target: pending.target });
  }

  // Follow this folder's listing (adjusting state while rendering, not in an effect): it starts over after
  // the move, then is ready (create the folder) or failed (drop the request).
  if (pending && pending.phase !== "resolving" && same(pending.target, location)) {
    if (pending.phase === "navigating" && listing === "loading") setPending({ phase: "loading", target: pending.target });
    else if (pending.phase === "loading" && listing === "ready") setPending({ phase: "create", target: pending.target });
    else if (pending.phase === "loading" && listing === "error") setPending(null);
  }

  // The mkdir itself is a side effect: once per request.
  const created = useRef<Pending | null>(null);
  useEffect(() => {
    if (pending?.phase !== "create" || created.current === pending) return;
    created.current = pending;
    create();
  }, [pending]);

  return (request) => setPending({ phase: "resolving", request });
}
