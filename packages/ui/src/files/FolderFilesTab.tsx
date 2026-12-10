"use client";

import { FilesExplorer, type FilesExplorerProps } from "./FilesExplorer";
import type { FilesComputer } from "./files-provider";
import { useFilesListing } from "./use-files-listing";

/**
 * Figma 99.1 Folder page (3613:6), Files tab. fid-team's FolderPage owns the header, the tabs, "Live in this folder"
 * and the 99.3 empty start; this is the Finder-like list (name, kind, size, modified; no project pill) of the folder,
 * rooted at the home-relative path WS-4's GET /api/projects/folder-metadata returns. Opening the page never claims
 * the folder as a project (no folder-target call); subfolders open in place.
 */
export function FolderFilesTab({ computer, path, onOpenFile }: {
  computer: FilesComputer;
  /** The folder, home-relative (folder-metadata's `path`). */
  path: string;
  onOpenFile?: FilesExplorerProps["onOpenFile"];
}) {
  return (
    // Figma 99.1: the list sits in a rounded, bordered card; it never navigates above the folder.
    <div data-folder-files="" className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border" style={{ borderColor: "var(--border-subtle)" }}>
      <FilesExplorer key={`${computer.id}\u0000${path}`} variant="panel" listStyle="folder-page" rootPath={path} computers={[computer]}
        initialLocation={{ computerId: computer.id, path }} {...(onOpenFile ? { onOpenFile } : {})} />
    </div>
  );
}

/**
 * How many items the Files tab shows in this folder (hidden and excluded entries left out, as the list does), for
 * the page header and the tab badge; 0 is the page's empty start. Null while loading or when the folder can't be
 * listed, so the page never claims an empty folder it couldn't read.
 */
export function useFolderItemCount(computer: FilesComputer | null, path: string): number | null {
  const provider = computer && computer.status !== "offline" ? computer.provider : null;
  const listing = useFilesListing(computer?.id ?? "", provider, path);
  return listing.status === "ready" ? listing.entries.length : null;
}
