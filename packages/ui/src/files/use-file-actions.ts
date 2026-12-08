"use client";

import { useCallback, useEffect, useState } from "react";
import type { FileEntry } from "@matrix-os/contracts";
import type { DesktopMenuItem } from "../desktop/desktop-menu-model";
import { buildFileMenuItems } from "./file-menu-model";
import { joinFilePath } from "./file-presentation";
import { FilesJobError, FilesProviderError, type FilesComputer, type FilesTrashReceipt } from "./files-provider";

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
  /** Names to rename together (several selected files); null when the dialog is closed. */
  batchRenaming: string[] | null;
  applyBatchRename: (renames: Array<{ from: string; to: string }>) => Promise<boolean>;
  closeBatchRename: () => void;
}

const JOB_MESSAGES: Record<FilesJobError["code"], string> = {
  conflict: "A file with that name already exists.",
  too_large: "That's too large to do here (256 MB or 10,000 items at most).",
  unsafe_archive: "This archive isn't safe to extract: it points outside its folder or links elsewhere.",
  busy: "Another job is still running. Try again in a moment.",
  not_found: "It isn't there anymore.",
  no_access: "You don't have access to change this.",
  offline: "This computer is offline.",
  unavailable: "That didn't work. Try again.",
};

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
/** "untitled folder", then "untitled folder 2", … the first name not already in the folder. */
export function freeFolderName(existing: readonly string[]): string {
  const taken = new Set(existing);
  if (!taken.has(NEW_FILES_FOLDER_NAME)) return NEW_FILES_FOLDER_NAME;
  for (let index = 2; index < 10_000; index += 1) {
    const name = `${NEW_FILES_FOLDER_NAME} ${index}`;
    if (!taken.has(name)) return name;
  }
  return `${NEW_FILES_FOLDER_NAME} ${Date.now()}`;
}

export function useFileActions({ computer, folder, existingNames = [], host, refresh, showVersions, open }: {
  computer: FilesComputer;
  folder: string;
  /** Names in the current folder (New folder never reuses one). */
  existingNames?: readonly string[];
  host: FileActionsHost;
  refresh: () => void;
  showVersions: (name: string) => void;
  /** Opens a folder in place or a file in its app. */
  open: (entry: FileEntry) => void;
}): FileActions {
  const mutate = computer.provider?.mutate;
  // Each pending rename and Undo remembers where it started, so a reply never lands on another folder or computer.
  const [renaming, setRenaming] = useState<{ name: string; isNew: boolean; identity?: string; computerId: string; folder: string } | null>(null);
  const [trashUndo, setTrashUndo] = useState<{ message: string; receipts: FilesTrashReceipt[]; id: number; restore: (receipt: FilesTrashReceipt) => Promise<unknown> } | null>(null);
  const here = useCallback((current: { computerId: string; folder: string } | null) => current !== null && current.computerId === computer.id && current.folder === folder, [computer.id, folder]);
  const [notice, setNotice] = useState<string | null>(null);
  const [batchRenaming, setBatchRenaming] = useState<{ names: string[]; computerId: string; folder: string } | null>(null);
  const jobs = computer.provider?.jobs;
  const runJob = useCallback(<T,>(work: Promise<T>, done: (value: T) => string) => {
    void work.then((value) => { setNotice(done(value)); refresh(); }, (error: unknown) => {
      console.warn("[files] Job failed:", error instanceof Error ? error.name : "UnknownError");
      setNotice(error instanceof FilesJobError ? JOB_MESSAGES[error.code] : JOB_MESSAGES.unavailable);
    });
  }, [refresh]);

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
          setTrashUndo({ id: Date.now(), receipts, restore: (receipt) => mutate.restore(receipt), message: receipts.length === 1 ? `Moved “${entries[0]!.name}” to Trash` : `Moved ${receipts.length} items to Trash` });
          refresh();
        }
      }
    })();
  }, [fail, folder, mutate, refresh]);

  const undoTrash = useCallback(() => {
    if (!trashUndo) return;
    // Receipts belong to the computer that trashed the files, even after switching to another one.
    const { receipts, restore } = trashUndo;
    setTrashUndo(null);
    void (async () => {
      try {
        for (const receipt of receipts) await restore(receipt);
      } catch (error: unknown) {
        fail(error, "Couldn't put it back. It's still in Trash.");
      } finally {
        refresh();
      }
    })();
  }, [fail, refresh, trashUndo]);

  const commitRename = useCallback((name: string, next: string) => {
    const current = renaming;
    setRenaming(null);
    const trimmed = next.trim();
    if (!mutate || !trimmed || trimmed === name || (current && !here(current))) return;
    if (!SAFE_NAME.test(trimmed)) {
      setNotice("Names can't contain slashes.");
      return;
    }
    const from = joinFilePath(folder, name);
    const to = joinFilePath(folder, trimmed);
    // The computer moves the file's tags and Recent entry as part of the rename (F-11), so the reloaded row keeps its dots.
    void mutate.rename(from, to).then(refresh, (error: unknown) => {
      fail(error, current?.isNew ? "Couldn't name the folder." : "Couldn't rename it.");
    });
  }, [fail, folder, here, mutate, refresh, renaming]);

  const cancelRename = useCallback(() => {
    const current = renaming;
    setRenaming(null);
    // Esc on a new, unnamed folder removes it (D-20). The computer does it, and only for the
    // folder that was created (same identity) while it holds nothing at all; the listing
    // cannot tell, since it shows neither hidden files nor symlinks. A folder that is kept
    // is not an error. A computer that cannot check keeps the folder.
    if (!current?.isNew || !current.identity || !mutate?.removeNewFolder || !here(current)) return;
    void mutate.removeNewFolder(joinFilePath(folder, current.name), current.identity).then(refresh, (error: unknown) => {
      console.warn("[files] The new folder was kept:", error instanceof FilesProviderError ? error.code : "unavailable");
      refresh();
    });
  }, [folder, here, mutate, refresh, renaming]);

  const newFolder = useCallback(() => {
    if (!mutate) return;
    const startedIn = { computerId: computer.id, folder };
    void (async () => {
      // The folder is created exclusively: a name taken since the listing loaded is skipped, never adopted.
      const taken = [...existingNames];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const name = freeFolderName(taken);
        if (!mutate.mkdirNew) {
          await mutate.mkdir(joinFilePath(folder, name));
          return { name };
        }
        const made = await mutate.mkdirNew(joinFilePath(folder, name));
        if (made !== "exists") return { name, identity: made.identity };
        taken.push(name);
      }
      throw new FilesProviderError("unavailable");
    })().then(({ name, identity }) => {
      refresh();
      setRenaming({ name, isNew: true, ...(identity ? { identity } : {}), ...startedIn });
    }, (error: unknown) => fail(error, "Couldn't create a folder here."));
  }, [computer.id, existingNames, fail, folder, mutate, refresh]);

  const menuItems = useCallback((selected: FileEntry[]): DesktopMenuItem[] => {
    if (selected.length === 0) return [];
    const single = selected.length === 1 ? selected[0]! : null;
    const paths = selected.map((entry) => joinFilePath(folder, entry.name));
    const openWith: DesktopMenuItem[] = [
      ...(single && single.type === "file" && host.onOpenFile
        ? [{ kind: "action" as const, id: "open-with-matrix", label: "Matrix editor", onSelect: () => open(single) }]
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
      ...(jobs ? { compress: () => runJob(jobs.compress(paths), (archive) => `Compressed to “${archive.split("/").at(-1)}”`) } : {}),
      ...(jobs && single?.type === "file" && /\.zip$/i.test(single.name) ? { extract: () => runJob(jobs.extract(paths[0]!), (target) => `Extracted to “${target.split("/").at(-1)}”`) } : {}),
      ...(jobs && selected.length > 1 ? { batchRename: () => setBatchRenaming({ names: selected.map((entry) => entry.name), computerId: computer.id, folder }) } : {}),
      ...(mutate && single ? { duplicate: () => void mutate.duplicate(paths[0]!).then(refresh, (error: unknown) => fail(error, "Couldn't duplicate it.")) } : {}),
      ...(mutate && single ? { rename: () => setRenaming({ name: single.name, isNew: false, computerId: computer.id, folder }) } : {}),
      ...(single?.type === "file" && computer.provider?.versions ? { versionHistory: () => showVersions(single.name) } : {}),
      copyPath: () => {
        void navigator.clipboard?.writeText(paths.join("\n")).then(
          () => setNotice(paths.length === 1 ? "Path copied" : `${paths.length} paths copied`),
          (error: unknown) => fail(error, "Couldn't copy the path."),
        );
      },
      ...(mutate ? { trash: () => trash(selected) } : {}),
    });
  }, [computer, fail, folder, host, jobs, mutate, open, refresh, runJob, showVersions, trash]);

  const applyBatchRename = useCallback(async (renames: Array<{ from: string; to: string }>): Promise<boolean> => {
    const current = batchRenaming;
    if (!current || !jobs || !here(current)) return false;
    try {
      const renamed = await jobs.batchRename(current.folder, renames);
      setNotice(renamed === 1 ? "Renamed 1 item" : `Renamed ${renamed} items`);
      refresh();
      return true;
    } catch (error: unknown) {
      console.warn("[files] Batch rename failed:", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }, [batchRenaming, here, jobs, refresh]);

  const backgroundItems: DesktopMenuItem[] = mutate
    ? [{ kind: "action", id: "new-folder", label: "New folder", shortcut: "⌘⇧N", onSelect: newFolder }]
    : [];

  return {
    menuItems,
    backgroundItems,
    // A rename started elsewhere (another folder or computer) is not shown here.
    renaming: renaming && here(renaming) ? { name: renaming.name, isNew: renaming.isNew } : null,
    startRename: (name) => setRenaming({ name, isNew: false, computerId: computer.id, folder }),
    commitRename,
    cancelRename,
    trashUndo: trashUndo ? { message: trashUndo.message, undo: undoTrash } : null,
    dismissTrashUndo: () => setTrashUndo(null),
    notice,
    dismissNotice: () => setNotice(null),
    batchRenaming: batchRenaming && here(batchRenaming) ? batchRenaming.names : null,
    applyBatchRename,
    closeBatchRename: () => setBatchRenaming(null),
  };
}
