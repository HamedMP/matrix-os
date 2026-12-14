import { DesktopItemName, type DesktopSortKey } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";
import { useState } from "react";

import type { MatrixApp } from "../apps/registry";
import {
  desktopItems,
  gridFor,
  movedCells,
  placeItems,
  tidiedCells,
  type DesktopItem,
  type Point,
} from "./icon-layout";
import { folderName, writeIcons } from "./icon-model";
import { useDesktopPreferences } from "./preferences";
import type { Area } from "./windows";

type Panel = { readonly kind: "folder" | "info" | "trash"; readonly item: DesktopItem };

export const useDesktopItems = (apps: readonly MatrixApp[], area: Area, openApp: (app: MatrixApp) => boolean) => {
  const { desktop, update, undo } = useDesktopPreferences();
  const [selected, select] = useState<readonly string[]>([]);
  const [editing, edit] = useState<string | null>(null);
  const [panel, showPanel] = useState<Panel | null>(null);
  const [cut, setCut] = useState<readonly string[]>([]);

  const items = desktopItems(apps, desktop);
  const root = items.filter((item) => item.kind === "folder" || !item.folderId);
  const grid = gridFor(area, desktop.iconSize, root.length + 1);
  const placed = placeItems(root, desktop, grid);

  const markOpened = (app: MatrixApp) => {
    const id = `app:${app.id}`;
    const previous = desktop.icons.find((icon) => icon.id === id);
    const openedAt = Date.now();
    update({ icons: writeIcons(desktop.icons, [{ id, addedAt: previous?.addedAt ?? 0, openedAt }]) });
  };

  const rename = (item: DesktopItem, candidate: string) => {
    const parsed = DesktopItemName.safeParse(candidate);
    if (!parsed.success) {
      toast({ title: "Use a name between 1 and 80 characters", tone: "failed" });
      edit(null);
      return;
    }
    const name = parsed.data;
    const saved =
      item.kind === "folder"
        ? update({ folders: desktop.folders.map((folder) => (folder.id === item.id ? { ...folder, name } : folder)) })
        : update({ icons: writeIcons(desktop.icons, [{ id: item.id, name }]) });
    edit(null);
    return saved;
  };

  const newFolder = () => {
    if (desktop.folders.length >= 64) {
      toast({ title: "The desktop can hold up to 64 folders", tone: "failed" });
      return;
    }
    const folder = { id: `folder:${crypto.randomUUID()}`, name: folderName(desktop.folders), addedAt: Date.now() };
    if (update({ folders: [...desktop.folders, folder], showIcons: true })) {
      select([folder.id]);
      showPanel(null);
      edit(folder.id);
    }
  };

  const open = (item: DesktopItem) => {
    if (item.kind === "folder") {
      update({
        folders: desktop.folders.map((folder) =>
          folder.id === item.id ? { ...folder, openedAt: Date.now() } : folder,
        ),
      });
      showPanel({ kind: "folder", item });
      return;
    }
    showPanel(null);
    if (openApp(item.app)) markOpened(item.app);
  };

  const tidy = (sortBy?: DesktopSortKey) =>
    update({ icons: writeIcons(desktop.icons, tidiedCells(placed, grid, sortBy)), sortBy: sortBy ?? null });

  const folderAt = (moving: readonly string[], delta: Point) => {
    const first = placed.find((item) => item.id === moving[0]);
    if (!first || moving.some((id) => !items.some((item) => item.id === id && item.kind === "app"))) return;
    const column = first.cell.column + Math.round(delta.x / grid.width);
    const row = first.cell.row + Math.round(delta.y / grid.height);
    return placed.find((item) => item.kind === "folder" && item.cell.column === column && item.cell.row === row);
  };

  const move = (ids: readonly string[], delta: Point) => {
    const folder = folderAt(ids, delta);
    if (folder) {
      if (
        update({
          icons: writeIcons(
            desktop.icons,
            ids.map((id) => ({ id, folderId: folder.id })),
          ),
        })
      )
        select([folder.id]);
      return;
    }
    update({ icons: writeIcons(desktop.icons, movedCells(placed, ids, delta, grid)), sortBy: null });
  };

  const copy = (item: DesktopItem) => {
    if (item.kind !== "app") return;
    const selection = selected.includes(item.id) ? selected : [item.id];
    setCut(
      items.filter((candidate) => candidate.kind === "app" && selection.includes(candidate.id)).map(({ id }) => id),
    );
  };

  const paste = (folderId?: string) => {
    if (cut.length === 0) return;
    const icons = writeIcons(
      desktop.icons,
      cut.map((id) => {
        const current = desktop.icons.find((icon) => icon.id === id);
        return { ...current, id, folderId };
      }),
    );
    if (update({ icons, showIcons: true })) {
      select(cut);
      setCut([]);
    }
  };

  const restoreShortcut = (app: MatrixApp) => {
    const id = `app:${app.id}`;
    if (
      update({
        icons: writeIcons(desktop.icons, [{ id, trashed: false, folderId: undefined, addedAt: Date.now() }]),
        showIcons: true,
      })
    )
      select([id]);
  };

  const trash = (item: DesktopItem) => {
    const patch =
      item.kind === "folder"
        ? {
            folders: desktop.folders.filter(({ id }) => id !== item.id),
            icons: desktop.icons
              .filter(({ id }) => id !== item.id)
              .map((icon) => (icon.folderId === item.id ? { ...icon, folderId: undefined } : icon)),
          }
        : { icons: writeIcons(desktop.icons, [{ id: item.id, trashed: true }]) };
    if (!update(patch)) return false;
    showPanel(null);
    select((ids) => ids.filter((id) => id !== item.id));
    setCut((ids) => ids.filter((id) => id !== item.id));
    return true;
  };

  return {
    items,
    placed,
    grid,
    selected,
    select,
    editing,
    edit,
    panel,
    showPanel,
    cut,
    copy,
    paste,
    open,
    desktop,
    update,
    undo,
    markOpened,
    rename,
    newFolder,
    tidy,
    move,
    folderAt,
    trash,
    restoreShortcut,
  };
};
export type DesktopItems = ReturnType<typeof useDesktopItems>;
