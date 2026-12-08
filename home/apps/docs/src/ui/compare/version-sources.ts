/**
 * What the Compare panel offers under "Compare with" (spec 2788 OFF-2), in
 * order: earlier versions of the same file (WS-9 `files.versions`, not yet
 * reachable from apps, so absent), sibling files that share the stem
 * (`contract-v2.docx` beside `contract.docx`), then Browse.
 */
import type { BridgeFileEntry } from "../../../../_shared/matrix-os";

export const MAX_SIBLINGS = 8;

/** `contract-v2`, `Contract (3)`, `contract_final`, `contract copy` all share the stem `contract`. */
export function documentStem(name: string): string {
  return name
    .replace(/\.docx$/i, "")
    .toLowerCase()
    .replace(/\s*\(\d+\)$/, "")
    .replace(/[\s._-]*(?:v\d+|version\s*\d+|final|draft|copy|redline[sd]?|signed|old|new)$/g, "")
    .replace(/[\s._-]+$/, "")
    .trim();
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** The folder the open document is in, to list for siblings. */
export function siblingFolder(path: string): string {
  return dirOf(path);
}

/** Other `.docx` files in the same folder with the same stem, newest first. */
export function siblingCandidates(currentPath: string, entries: readonly BridgeFileEntry[]): BridgeFileEntry[] {
  const currentName = currentPath.slice(currentPath.lastIndexOf("/") + 1);
  const stem = documentStem(currentName);
  if (stem === "") return [];
  return entries
    .filter((entry) => entry.kind === "file" && entry.path !== currentPath && /\.docx$/i.test(entry.name) && documentStem(entry.name) === stem)
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
    .slice(0, MAX_SIBLINGS);
}
