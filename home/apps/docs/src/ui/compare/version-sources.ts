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
    // A separator must come first, so "Renew" or "Unsigned" keep their own stem.
    .replace(/[\s._-]+(?:v\d+|version\s*\d+|final|draft|copy|redline[sd]?|signed|old|new)$/g, "")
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

/** One commit of a file's history (WS-9 `FileVersionSchema`). */
export interface FileVersionEntry { commit: string; message: string; date: string; author: string }

/** `MatrixOS.files.versions` (WS-9, 914b66b43c): present on hosts that carry it, absent on older ones. */
export interface FilesVersionsApi {
  list(path: string, options?: { limit?: number }): Promise<{ status: "ok"; path: string; versions: FileVersionEntry[] } | { status: "no_history"; path: string }>;
  read(path: string, commit: string): Promise<{ bytes: Uint8Array }>;
}

export const MAX_VERSIONS = 10;
const COMMIT = /^[0-9a-f]{40}$/;

export function versionsApiOf(files: unknown): FilesVersionsApi | null {
  const versions = (files as { versions?: Partial<FilesVersionsApi> } | null | undefined)?.versions;
  return versions && typeof versions.list === "function" && typeof versions.read === "function" ? versions as FilesVersionsApi : null;
}

/**
 * Versions to offer: valid commits only, newest first. The newest is left out only
 * when `newestIsSaved` (its content equals the saved file, so comparing would show
 * nothing); otherwise it is the one useful comparison and stays.
 */
export function earlierVersions(reply: Awaited<ReturnType<FilesVersionsApi["list"]>>, newestIsSaved = false): FileVersionEntry[] {
  if (reply.status !== "ok") return [];
  const valid = reply.versions.filter((version) => COMMIT.test(version.commit));
  return (newestIsSaved ? valid.slice(1) : valid).slice(0, MAX_VERSIONS);
}

/** Whether two byte arrays hold the same content. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index++) if (a[index] !== b[index]) return false;
  return true;
}
