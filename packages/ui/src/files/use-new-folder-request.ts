import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FilesComputer, FilesProjectRef } from "./files-provider";
import { filesListingKey, type FilesListingState } from "./use-files-listing";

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
  | { phase: "go" | "navigating" | "create"; target: Location }
  | { phase: "failed"; message: string };

const same = (a: Location, b: Location) => a.computerId === b.computerId && a.path === b.path;

/**
 * Runs a New folder request: resolve the folder (files-location), go there, wait for that folder's own
 * listing (the listing names the folder it is for, so a previous folder's rows never count), then create
 * "untitled folder" in rename. A failed lookup or listing drops the request and says so; nothing is created.
 */
export function useNewFolderRequest(options: {
  computers: readonly FilesComputer[];
  location: Location;
  listing: Pick<FilesListingState, "status" | "key">;
  go: (next: Location) => void;
  newFolder: (() => void) | null;
  /** Files' notice line: a dropped request says why. */
  onFail: (message: string) => void;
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
        // Home is for no project or one this computer doesn't have (null), never a failed lookup.
        console.warn("[files] New folder: project lookup failed:", error instanceof Error ? error.name : "UnknownError");
        setPending({ phase: "failed", message: "Couldn't open the project's folder. Try again." });
        return;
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

  // Say why a request stopped, while rendering (the notice is this component's own state).
  if (pending?.phase === "failed") {
    options.onFail(pending.message);
    setPending(null);
  }

  // Move there while rendering (go is this component's own state); already there, nothing to move.
  if (pending?.phase === "go") {
    if (!same(pending.target, location)) options.go(pending.target);
    setPending({ phase: "navigating", target: pending.target });
  }

  // Follow that folder's own listing (adjusting state while rendering, not in an effect): ready creates the
  // folder, failed drops the request.
  if (pending?.phase === "navigating" && listing.key === filesListingKey(pending.target.computerId, pending.target.path)) {
    if (listing.status === "ready") setPending({ phase: "create", target: pending.target });
    else if (listing.status === "error") setPending({ phase: "failed", message: "Couldn't add a folder there. Try again." });
  }

  // The mkdir itself is a side effect: once per request. It starts in rename; Esc on a folder that is still
  // empty and unnamed removes it again, while one that gained files stays.
  const created = useRef<Pending | null>(null);
  useEffect(() => {
    if (pending?.phase !== "create" || created.current === pending) return;
    created.current = pending;
    create();
  }, [pending]);

  return (request) => setPending({ phase: "resolving", request });
}
