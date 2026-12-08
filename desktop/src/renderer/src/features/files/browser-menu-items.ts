import type { ComponentProps } from "react";
import { ContextMenu } from "../../design/primitives";
import type { BrowserSelection } from "./ComputerFileBrowser";
import { canMutateBrowserEntry, isBrowserFilePath, isProtectedFolderCreationParentPath } from "./browser-entries";
import type { FilesActions } from "./use-files-actions";

interface FileMenuOptions {
  selection: BrowserSelection | null;
  directory: string;
  ready: boolean;
  onOpen?: (selection: BrowserSelection) => void;
  onQuickLook: (selection: BrowserSelection) => void;
  onDownload?: (path: string, size?: number) => void;
  onOpenFolderInNewTab?: (path: string, name: string) => void;
  onRequestCreateFolder?: (path: string) => void;
  onTrash?: (selection: BrowserSelection) => void;
  fileActions?: FilesActions;
  downloadPending: boolean;
  trashPending: boolean;
  isCurrent: () => boolean;
}

export function browserMenuItems({
  selection, directory, ready, onOpen, onQuickLook, onDownload, onOpenFolderInNewTab,
  onRequestCreateFolder, onTrash, fileActions, downloadPending, trashPending, isCurrent,
}: FileMenuOptions): ComponentProps<typeof ContextMenu>["items"] {
  const items: ComponentProps<typeof ContextMenu>["items"] = [];
  if (!ready) return items;
  const add = (label: string, select: () => void, disabled = false, danger = false) => {
    items.push({ label, disabled, danger, onSelect: () => { if (isCurrent()) select(); } });
  };
  if (selection) {
    const { path, entry } = selection;
    if (entry.type === "file" && onDownload) add("Download", () => onDownload(path, entry.sizeBytes), downloadPending);
    if (onOpen && isBrowserFilePath(path)) {
      add("Open", () => onOpen(selection));
      if (entry.type === "file") add("Quick Look", () => onQuickLook(selection));
    }
    if (entry.type === "directory" && onOpenFolderInNewTab) {
      add("Open in new tab", () => onOpenFolderInNewTab(path, entry.name));
    }
    if (fileActions && isBrowserFilePath(path)) {
      if (canMutateBrowserEntry(path)) {
        add("Copy", () => fileActions.putOnClipboard(path, "copy"), fileActions.pending);
        add("Cut", () => fileActions.putOnClipboard(path, "cut"), fileActions.pending);
        add("Duplicate", () => fileActions.duplicate(path), fileActions.pending);
      }
      add("Copy Path", () => fileActions.copyPath(path));
    }
  } else if (fileActions?.canPaste(directory)) {
    add("Paste", () => fileActions.paste(directory), fileActions.pending);
  }
  const creationParent = selection?.entry.type === "directory" ? selection.path : directory;
  if (onRequestCreateFolder && !isProtectedFolderCreationParentPath(creationParent)) {
    add("New folder…", () => onRequestCreateFolder(creationParent));
  }
  if (selection && onTrash && canMutateBrowserEntry(selection.path)) {
    add("Move to Trash", () => onTrash(selection), trashPending, true);
  }
  return items;
}
