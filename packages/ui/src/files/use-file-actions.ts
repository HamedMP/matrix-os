"use client";

import { useCallback, useEffect, useState } from "react";
import type { FileEntry } from "@matrix-os/contracts";
import type { DesktopMenuItem } from "../desktop/desktop-menu-model";
import { buildFileMenuItems } from "./file-menu-model";
import { joinFilePath } from "./file-presentation";
import { FilesProviderError, type FilesComputer, type FilesTrashReceipt } from "./files-provider";

export const FILES_TRASH_UNDO_MS = 5_000;
export const NEW_FILES_FOLDER_NAME = "untitled folder";
const SAFE_NAME = /^[^/\\\u0000-\u001f]{1,255}$/;

export interface FileActionsHost {
  onOpenFile?: (computer: FilesComputer, path: string, entry: FileEntry) => void;
  /** WS-1 `terminals.run({ computerId, cwd, focus })`; "Terminal here" is hidden without it. */
  onOpenTerminal?: (computer: FilesComputer, cwd: string) => void;
  /** WS-5 `chats.create({ context })`; "Ask agent" is hidden without it. */
  onAskAgent?: (computer: FilesComputer, paths: string[]) => void;
  /** F-11 Tags › for the selection. */
  tagItems?: (selected: FileEntry[], paths: string[]) => DesktopMenuItem[];
  /** F-9 targets for the selection; empty when no other computer can receive files. */
  transferItems?: (selected: FileEntry[], paths: string[]) => { copyTo: DesktopMenuItem[]; moveTo: DesktopMenuItem[] };
}

export interface FileActions {
  menuItems: (selected: FileEntry[]) => DesktopMenuItem[];
  backgroundItems: DesktopMenuItem[];
  renaming: { name: string; isNew: boolean } | null;
  startRename: (name: string) => void;
  commitRename: (name: string, next: string) => void;
  cancelRename: () => void;
  trashUndo: { message: string; undo: () => void } | null;
  dismissTrashUndo: () => void;
  notice: string | null;
  dismissNotice: () => void;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof FilesProviderError && error.code === "no_access") return "You don't have access to change this.";
  if (error instanceof FilesProviderError && error.code === "offline") return "This computer is offline.";
  return fallback;
}

/**
 * F-11 actions for one folder: open, rename (inline), duplicate, new folder
 * already in rename (D-20), copy path, version history and Move to Trash with
 * a 5 s Undo. Every change goes through the computer's own provider and
 * refreshes the listing only after the server confirmed it.
 */
export function useFileActions({ computer, folder, host, refresh, showVersions, open }: {
  computer: FilesComputer;
  folder: string;
  host: FileActionsHost;
  refresh: () => void;
  showVersions: (name: string) => void;
  /** Opens a folder in place or a file in its app. */
  open: (entry: FileEntry) => void;
}): FileActions {
  const mutate = computer.provider?.mutate;
  const [renaming, setRenaming] = useState<{ name: string; isNew: boolean } | null>(null);
  const [trashUndo, setTrashUndo] = useState<{ message: string; receipts: FilesTrashReceipt[]; id: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!trashUndo) return;
    const timer = setTimeout(() => setTrashUndo((current) => current?.id === trashUndo.id ? null : current), FILES_TRASH_UNDO_MS);
    return () => clearTimeout(timer);
  }, [trashUndo]);

  const fail = useCallback((error: unknown, fallback: string) => {
    console.warn("[files] Action failed:", error instanceof Error ? error.name : "UnknownError");
    setNotice(errorMessage(error, fallback));
  }, []);

  const trash = useCallback((entries: FileEntry[]) => {
    if (!mutate || entries.length === 0) return;
    void (async () => {
      const receipts: FilesTrashReceipt[] = [];
      try {
        for (const entry of entries) receipts.push(await mutate.trash(joinFilePath(folder, entry.name)));
      } catch (error: unknown) {
        fail(error, "Couldn't move to Trash.");
      } finally {
        if (receipts.length > 0) {
          setTrashUndo({ id: Date.now(), receipts, message: receipts.length === 1 ? `Moved “${entries[0]!.name}” to Trash` : `Moved ${receipts.length} items to Trash` });
          refresh();
        }
      }
    })();
  }, [fail, folder, mutate, refresh]);

  const undoTrash = useCallback(() => {
    if (!trashUndo || !mutate) return;
    const { receipts } = trashUndo;
    setTrashUndo(null);
    void (async () => {
      try {
        for (const receipt of receipts) await mutate.restore(receipt);
      } catch (error: unknown) {
        fail(error, "Couldn't put it back. It's still in Trash.");
      } finally {
        refresh();
      }
    })();
  }, [fail, mutate, refresh, trashUndo]);

  const commitRename = useCallback((name: string, next: string) => {
    const current = renaming;
    setRenaming(null);
    const trimmed = next.trim();
    if (!mutate || !trimmed || trimmed === name) return;
    if (!SAFE_NAME.test(trimmed)) {
      setNotice("Names can't contain slashes.");
      return;
    }
    const from = joinFilePath(folder, name);
    const to = joinFilePath(folder, trimmed);
    void mutate.rename(from, to).then(async () => {
      // Tags follow the file (F-11) before the folder reloads, so the renamed row keeps its dots.
      // A failed move is logged; the rename itself stands.
      await computer.provider?.tags?.move(from, to).catch((error: unknown) => {
        console.warn("[files] Tags didn't follow the rename:", error instanceof Error ? error.name : "UnknownError");
      });
      refresh();
    }, (error: unknown) => {
      fail(error, current?.isNew ? "Couldn't name the folder." : "Couldn't rename it.");
    });
  }, [computer, fail, folder, mutate, refresh, renaming]);

  const cancelRename = useCallback(() => {
    const current = renaming;
    setRenaming(null);
    // Esc on a new, unnamed folder removes it (D-20); the folder is empty, so it goes to Trash quietly.
    if (current?.isNew && mutate) {
      void mutate.trash(joinFilePath(folder, current.name)).then(refresh, (error: unknown) => fail(error, "Couldn't remove the new folder."));
    }
  }, [fail, folder, mutate, refresh, renaming]);

  const newFolder = useCallback(() => {
    if (!mutate) return;
    void mutate.mkdir(joinFilePath(folder, NEW_FILES_FOLDER_NAME)).then(() => {
      refresh();
      setRenaming({ name: NEW_FILES_FOLDER_NAME, isNew: true });
    }, (error: unknown) => fail(error, "Couldn't create a folder here."));
  }, [fail, folder, mutate, refresh]);

  const menuItems = useCallback((selected: FileEntry[]): DesktopMenuItem[] => {
    if (selected.length === 0) return [];
    const single = selected.length === 1 ? selected[0]! : null;
    const paths = selected.map((entry) => joinFilePath(folder, entry.name));
    const openWith: DesktopMenuItem[] = [
      ...(single && single.type === "file" && host.onOpenFile
        ? [{ kind: "action" as const, id: "open-with-matrix", label: "Matrix editor", onSelect: () => host.onOpenFile?.(computer, paths[0]!, single) }]
        : []),
      ...(host.onOpenTerminal
        ? [{ kind: "action" as const, id: "open-with-terminal", label: "Terminal here", onSelect: () => host.onOpenTerminal?.(computer, single?.type === "directory" ? paths[0]! : folder) }]
        : []),
    ];
    return buildFileMenuItems({
      ...(single ? { open: () => open(single) } : {}),
      openWith,
      ...(host.onAskAgent ? { askAgent: () => host.onAskAgent?.(computer, paths) } : {}),
      ...(host.transferItems ? host.transferItems(selected, paths) : {}),
      ...(host.tagItems ? { tags: host.tagItems(selected, paths) } : {}),
      ...(mutate && single ? { duplicate: () => void mutate.duplicate(paths[0]!).then(refresh, (error: unknown) => fail(error, "Couldn't duplicate it.")) } : {}),
      ...(mutate && single ? { rename: () => setRenaming({ name: single.name, isNew: false }) } : {}),
      ...(single?.type === "file" && computer.provider?.versions ? { versionHistory: () => showVersions(single.name) } : {}),
      copyPath: () => {
        void navigator.clipboard?.writeText(paths.join("\n")).then(
          () => setNotice(paths.length === 1 ? "Path copied" : `${paths.length} paths copied`),
          (error: unknown) => fail(error, "Couldn't copy the path."),
        );
      },
      ...(mutate ? { trash: () => trash(selected) } : {}),
    });
  }, [computer, fail, folder, host, mutate, open, refresh, showVersions, trash]);

  const backgroundItems: DesktopMenuItem[] = mutate
    ? [{ kind: "action", id: "new-folder", label: "New folder", shortcut: "⌘⇧N", onSelect: newFolder }]
    : [];

  return {
    menuItems,
    backgroundItems,
    renaming,
    startRename: (name) => setRenaming({ name, isNew: false }),
    commitRename,
    cancelRename,
    trashUndo: trashUndo ? { message: trashUndo.message, undo: undoTrash } : null,
    dismissTrashUndo: () => setTrashUndo(null),
    notice,
    dismissNotice: () => setNotice(null),
  };
}
