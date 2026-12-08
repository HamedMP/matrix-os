"use client";

import { useCallback, useMemo, useState } from "react";
import {
  DESKTOP_EXTRAS_LIMITS,
  findOpenOsViewDesktopSlot,
  type OsViewDesktopBounds,
  desktopFolderAtPoint,
  moveAppIntoDesktopFolder,
  removeAppFromDesktopFolders,
  type DesktopFolder,
  type OsViewDesktopIcon,
} from "@matrix-os/contracts";
import { randomUUID } from "../random-uuid";
import type { DesktopExtrasHandle } from "./use-desktop-extras";

export const NEW_FOLDER_NAME = "untitled folder";

function newFolderId(): string {
  return `osvf_${randomUUID().replaceAll("-", "")}`;
}

export interface DesktopFoldersController {
  /** Empty when the Desktop preferences are unavailable (flag off). */
  folders: DesktopFolder[];
  available: boolean;
  /** The folder whose name is being typed right after New folder (D-20). */
  editingFolderId: string | null;
  openFolderId: string | null;
  setOpenFolderId: (folderId: string | null) => void;
  createFolder: (at: { x: number; y: number }) => void;
  /** New folder from the Desktop menu: the first free grid slot, already in rename (D-20). */
  createFolderInFreeSlot: (bounds: OsViewDesktopBounds) => void;
  /** `editedFrom`: the name the rename field opened with. */
  commitFolderName: (folderId: string, name: string, editedFrom?: string) => void;
  /** Esc on a new, still-empty folder removes it; on a named one it only stops editing. */
  cancelFolderName: (folderId: string) => void;
  moveIntoFolder: (folderId: string, path: string) => Promise<boolean>;
  /** Takes an app out of its folder and puts its icon where it was dropped. */
  moveOutOfFolder: (path: string, at: { x: number; y: number }) => Promise<boolean>;
  moveFolder: (folderId: string, at: { x: number; y: number }) => void;
  deleteFolder: (folderId: string) => void;
  folderAt: (point: { x: number; y: number }) => DesktopFolder | null;
  /** Says when an edit gave way to another surface's change (e.g. a rename made elsewhere). */
  notice: string | null;
  dismissNotice: () => void;
}

/**
 * Folders on the Desktop (D-5, D-6, D-20). Every change is a whole-list patch
 * rebuilt from the latest revision, so a 409 from another surface re-applies
 * this edit on top of theirs instead of dropping it.
 */
export function useDesktopFolders(extras: DesktopExtrasHandle): DesktopFoldersController {
  const { state, update, status } = extras;
  const available = status === "ready" && state !== null;
  const folders = useMemo(() => (available ? state!.desktopExtras.folders : []), [available, state]);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [openFolderId, setOpenFolderId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const withFolders = useCallback((change: (latest: DesktopFolder[]) => DesktopFolder[] | null) => update((latest) => {
    const next = change(latest.desktopExtras.folders);
    return next ? { desktopExtras: { folders: next } } : null;
  }), [update]);

  const createFolder = useCallback((at: { x: number; y: number }) => {
    if (folders.length >= DESKTOP_EXTRAS_LIMITS.folders) return;
    const folderId = newFolderId();
    setEditingFolderId(folderId);
    void withFolders((latest) => latest.length >= DESKTOP_EXTRAS_LIMITS.folders
      ? null
      : [...latest, { folderId, name: NEW_FOLDER_NAME, items: [], x: Math.round(at.x), y: Math.round(at.y) }]);
  }, [folders.length, withFolders]);

  const createFolderInFreeSlot = useCallback((bounds: OsViewDesktopBounds) => {
    if (!state) return;
    const taken = [
      ...state.document.desktop.icons,
      ...state.desktopExtras.folders.map((folder) => ({ path: folder.folderId, x: folder.x, y: folder.y })),
    ];
    const slot = findOpenOsViewDesktopSlot(taken, bounds) ?? { x: 20, y: 20 };
    createFolder(slot);
  }, [createFolder, state]);

  const commitFolderName = useCallback((folderId: string, name: string, editedFromName?: string) => {
    setEditingFolderId((current) => current === folderId ? null : current);
    const trimmed = name.trim().slice(0, DESKTOP_EXTRAS_LIMITS.nameLength);
    if (!trimmed) return;
    // The name the field opened with (the shown name when the caller has none): if another
    // surface renamed the folder since, even while the field was open, theirs stays.
    const editedFrom = editedFromName ?? folders.find((folder) => folder.folderId === folderId)?.name;
    void withFolders((latest) => {
      const current = latest.find((folder) => folder.folderId === folderId);
      if (!current || current.name === trimmed) return null;
      if (editedFrom !== undefined && current.name !== editedFrom) {
        setNotice(`This folder was renamed elsewhere to “${current.name}”.`);
        return null;
      }
      return latest.map((folder) => folder.folderId === folderId ? { ...folder, name: trimmed } : folder);
    });
  }, [folders, withFolders]);

  /** Deleting a folder never deletes apps: its apps go back onto the Desktop next to where it was. */
  const deleteFolder = useCallback((folderId: string) => {
    setOpenFolderId((current) => current === folderId ? null : current);
    void update((latest) => {
      const folder = latest.desktopExtras.folders.find((candidate) => candidate.folderId === folderId);
      if (!folder) return null;
      const onDesktop = new Set(latest.document.desktop.icons.map((icon) => icon.path));
      const returned = folder.items.filter((path) => !onDesktop.has(path))
        .map((path, index) => ({ path, x: folder.x, y: folder.y + (index + 1) * 92 }));
      return {
        ...(returned.length > 0 ? { desktop: { icons: [...latest.document.desktop.icons, ...returned] } } : {}),
        desktopExtras: { folders: latest.desktopExtras.folders.filter((candidate) => candidate.folderId !== folderId) },
      };
    });
  }, [update]);

  const cancelFolderName = useCallback((folderId: string) => {
    setEditingFolderId((current) => current === folderId ? null : current);
    const folder = folders.find((candidate) => candidate.folderId === folderId);
    if (folder && folder.items.length === 0 && folder.name === NEW_FOLDER_NAME) deleteFolder(folderId);
  }, [deleteFolder, folders]);

  const moveIntoFolder = useCallback(
    (folderId: string, path: string) => withFolders((latest) => moveAppIntoDesktopFolder(latest, folderId, path)),
    [withFolders],
  );

  const moveOutOfFolder = useCallback((path: string, at: { x: number; y: number }) => update((latest) => {
    if (!latest.desktopExtras.folders.some((folder) => folder.items.includes(path))) return null;
    const icons: OsViewDesktopIcon[] = latest.document.desktop.icons.filter((icon) => icon.path !== path);
    icons.push({ path, x: Math.max(0, Math.round(at.x)), y: Math.max(0, Math.round(at.y)) });
    return {
      desktop: { icons },
      desktopExtras: { folders: removeAppFromDesktopFolders(latest.desktopExtras.folders, path) },
    };
  }), [update]);

  const moveFolder = useCallback((folderId: string, at: { x: number; y: number }) => {
    void withFolders((latest) => latest.map((folder) => folder.folderId === folderId
      ? { ...folder, x: Math.max(0, Math.round(at.x)), y: Math.max(0, Math.round(at.y)) }
      : folder));
  }, [withFolders]);

  const folderAt = useCallback((point: { x: number; y: number }) => desktopFolderAtPoint(folders, point), [folders]);

  return {
    folders,
    available,
    editingFolderId,
    openFolderId,
    setOpenFolderId,
    createFolder,
    createFolderInFreeSlot,
    commitFolderName,
    cancelFolderName,
    moveIntoFolder,
    moveOutOfFolder,
    moveFolder,
    deleteFolder,
    folderAt,
    notice,
    dismissNotice: () => setNotice(null),
  };
}
