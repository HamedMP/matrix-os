"use client";

import { Folder } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { desktopFolderPreview, type DesktopFolder } from "@matrix-os/contracts";
import { buildAppMenuItems, type DesktopMenuItem } from "./desktop-menu-model";
import { DesktopContextMenu, openContextMenuFromKeyboard } from "./DesktopContextMenu";
import type { DesktopFoldersController } from "./use-desktop-folders";
import { DesktopUndoToast } from "./DesktopDialogs";

export const DESKTOP_FOLDER_HINT = "Drag apps in or out · click outside or press Esc to close";

/** How a host draws one app: a mini icon (folder preview) or a full one (popover). */
export interface DesktopFolderAppRenderer {
  name: (path: string) => string | null;
  icon: (path: string, size: number) => ReactNode;
  open: (path: string) => void;
}

const glass: CSSProperties = {
  background: "color-mix(in srgb, var(--bg-surface, #fff) 55%, transparent)",
  boxShadow: "inset 0 0 0 1px color-mix(in srgb, #fff 55%, transparent), 0 1px 2px rgba(0,0,0,.12)",
  backdropFilter: "blur(18px)",
};

/** D-5: 52 px tile, 12 px radius, glass fill, 2×2 minis up to 4 apps and 3×3 from 5; empty shows the empty glyph. */
export function DesktopFolderTile({
  folder,
  apps,
  dragOver = false,
  selected = false,
  tilePx = 52,
  labelStyle,
}: {
  folder: DesktopFolder;
  apps: DesktopFolderAppRenderer;
  dragOver?: boolean;
  selected?: boolean;
  tilePx?: number;
  labelStyle?: CSSProperties;
}) {
  const shownItems = folder.items.filter((path) => apps.name(path) !== null);
  const preview = desktopFolderPreview(shownItems);
  const mini = preview.columns === 3 ? Math.floor(tilePx / 4.6) : Math.floor(tilePx / 3.2);
  return (
    <span className="flex flex-col items-center gap-1.5" data-folder-count={shownItems.length} data-folder-state={dragOver ? "drag-over" : selected ? "selected" : "default"}>
      <span
        className="relative grid place-items-center rounded-[12px] transition-transform duration-150"
        style={{
          ...glass,
          width: tilePx,
          height: tilePx,
          ...(dragOver ? { transform: "scale(1.08)", boxShadow: `${glass.boxShadow}, 0 0 0 2px var(--accent, #3b82f6)` } : {}),
          ...(selected ? { boxShadow: `${glass.boxShadow}, 0 0 0 2px #fff` } : {}),
        }}
      >
        {preview.columns === 0 ? (
          <Folder size={Math.round(tilePx * 0.36)} aria-hidden="true" style={{ opacity: 0.55 }} />
        ) : (
          <span
            className="grid gap-[3px]"
            style={{ gridTemplateColumns: `repeat(${preview.columns}, ${mini}px)` }}
            aria-hidden="true"
          >
            {preview.shown.map((path) => (
              <span key={path} className="block overflow-hidden rounded-[3px]" style={{ width: mini, height: mini }}>
                {apps.icon(path, mini)}
              </span>
            ))}
          </span>
        )}
      </span>
      <span
        className="max-w-[76px] truncate rounded px-1 text-[12px] font-medium"
        style={selected ? { ...labelStyle, background: "var(--accent, #3b82f6)", color: "#fff", textShadow: "none" } : labelStyle}
      >
        {folder.name}
      </span>
    </span>
  );
}

/** `onCommit` also gets the name the field opened with, so a rename made elsewhere meanwhile is never overwritten. */
function FolderNameInput({ initial, onCommit, onCancel, label }: { initial: string; onCommit: (name: string, editedFrom: string) => void; onCancel: () => void; label: string }) {
  const [editedFrom] = useState(initial);
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      aria-label={label}
      value={value}
      maxLength={64}
      className="w-[96px] rounded border px-1 text-center text-[12px] outline-none"
      style={{ background: "var(--bg-surface, #fff)", color: "var(--text-primary, #111)", borderColor: "var(--accent, #3b82f6)" }}
      onChange={(event) => setValue(event.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          done.current = true;
          onCommit(value, editedFrom);
        } else if (event.key === "Escape") {
          done.current = true;
          onCancel();
        }
      }}
      onBlur={() => {
        if (!done.current) onCommit(value, editedFrom);
      }}
    />
  );
}

/** D-6: the folder's grid popover with an editable title. Dragging an app out of it puts the icon on the Desktop. */
export function DesktopFolderPopover({
  folder,
  controller,
  apps,
  zIndex,
  offsetY = 0,
}: {
  folder: DesktopFolder;
  controller: DesktopFoldersController;
  apps: DesktopFolderAppRenderer;
  zIndex: number;
  /** Host chrome above the grid (Web Desktop's top bar): a drop point is converted to grid coordinates. */
  offsetY?: number;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const close = () => controller.setOpenFolderId(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") controller.setOpenFolderId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [controller]);
  const items = folder.items.filter((path) => apps.name(path) !== null);
  return (
    <div className="pointer-events-auto fixed inset-0 grid place-items-center" style={{ zIndex }} data-desktop-folder-popover>
      <button type="button" aria-label="Close folder" className="absolute inset-0 cursor-default" onClick={close} />
      <div
        ref={panelRef}
        role="dialog"
        aria-label={folder.name}
        className="relative w-[min(440px,calc(100vw-32px))] rounded-[20px] p-5 shadow-2xl"
        style={{ background: "color-mix(in srgb, var(--bg-surface, #fff) 88%, transparent)", backdropFilter: "blur(24px)", color: "var(--text-primary, #111)" }}
      >
        <div className="mb-4 flex justify-center rounded-lg px-3 py-1.5" style={{ background: "color-mix(in srgb, var(--bg-hover, #f2f2f2) 70%, transparent)" }}>
          {editing ? (
            <FolderNameInput
              initial={folder.name}
              label="Folder name"
              onCommit={(name, editedFrom) => { setEditing(false); controller.commitFolderName(folder.folderId, name, editedFrom); }}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <button type="button" className="text-[17px] font-semibold" onClick={() => setEditing(true)} aria-label={`Rename ${folder.name}`}>
              {folder.name} <span aria-hidden="true" className="text-[13px] opacity-50">✎</span>
            </button>
          )}
        </div>
        {items.length === 0 ? (
          <p className="py-8 text-center text-[13px] opacity-60">This folder is empty. Drag apps here from the Desktop.</p>
        ) : (
          <div className="grid grid-cols-4 gap-x-2 gap-y-4">
            {items.map((path) => (
              <button
                key={path}
                type="button"
                data-folder-item={path}
                className="flex touch-none flex-col items-center gap-1.5 rounded-lg p-1 outline-none hover:bg-[var(--bg-hover,rgba(0,0,0,.05))] focus-visible:bg-[var(--bg-hover,rgba(0,0,0,.05))]"
                onDoubleClick={() => { close(); apps.open(path); }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") { close(); apps.open(path); }
                }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  const target = event.currentTarget;
                  target.setPointerCapture?.(event.pointerId);
                  const up = (upEvent: PointerEvent) => {
                    target.removeEventListener("pointerup", up);
                    const rect = panelRef.current?.getBoundingClientRect();
                    const outside = rect && (upEvent.clientX < rect.left || upEvent.clientX > rect.right
                      || upEvent.clientY < rect.top || upEvent.clientY > rect.bottom);
                    if (outside) void controller.moveOutOfFolder(path, { x: upEvent.clientX - 32, y: Math.max(0, upEvent.clientY - 32 - offsetY) });
                  };
                  target.addEventListener("pointerup", up);
                }}
              >
                <span className="block size-12">{apps.icon(path, 48)}</span>
                <span className="max-w-[92px] truncate text-[12px]">{apps.name(path)}</span>
              </button>
            ))}
          </div>
        )}
        <p className="mt-4 text-center text-[11px] opacity-55">{DESKTOP_FOLDER_HINT}</p>
      </div>
    </div>
  );
}

/**
 * All folder tiles on a Desktop plus the open popover, positioned on the same
 * grid as the host's app icons. `offsetY` is the host chrome above the grid.
 */
export function DesktopFoldersLayer({
  controller,
  apps,
  offsetY = 0,
  dragOverFolderId = null,
  labelStyle,
  zIndex,
  popoverZIndex,
  tilePx,
  onOverlayChange,
}: {
  controller: DesktopFoldersController;
  apps: DesktopFolderAppRenderer;
  offsetY?: number;
  dragOverFolderId?: string | null;
  labelStyle?: CSSProperties;
  zIndex?: number;
  popoverZIndex: number;
  tilePx?: number;
  /** Electron: a folder menu or popover is open (the shell holds a renderer overlay lease). */
  onOverlayChange?: (open: boolean) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const openFolder = controller.folders.find((folder) => folder.folderId === controller.openFolderId) ?? null;
  const menuFor = (folder: DesktopFolder): DesktopMenuItem[] => [
    ...buildAppMenuItems(folder.name, { open: () => controller.setOpenFolderId(folder.folderId) }),
    { kind: "separator", id: "folder-separator" },
    { kind: "action", id: "delete-folder", label: "Delete folder", danger: true, onSelect: () => controller.deleteFolder(folder.folderId) },
  ];
  const popoverOpen = openFolder !== null;
  useEffect(() => {
    if (!popoverOpen || !onOverlayChange) return;
    onOverlayChange(true);
    return () => onOverlayChange(false);
  }, [onOverlayChange, popoverOpen]);
  if (!controller.available) return null;
  return (
    <>
      {controller.folders.map((folder) => (
        <div
          key={folder.folderId}
          className="pointer-events-auto absolute"
          style={{ left: folder.x, top: folder.y + offsetY, zIndex, width: 76 }}
        >
          {controller.editingFolderId === folder.folderId ? (
            <span className="flex flex-col items-center gap-1.5">
              <DesktopFolderTile folder={folder} apps={apps} tilePx={tilePx} labelStyle={{ display: "none" }} />
              <FolderNameInput
                initial={folder.name}
                label="New folder name"
                onCommit={(name, editedFrom) => controller.commitFolderName(folder.folderId, name, editedFrom)}
                onCancel={() => controller.cancelFolderName(folder.folderId)}
              />
            </span>
          ) : (
            <DesktopContextMenu items={menuFor(folder)} label={folder.name} zIndex={popoverZIndex} onOpenChange={onOverlayChange}>
              <button
                type="button"
                aria-label={`${folder.name} folder, ${folder.items.length} ${folder.items.length === 1 ? "app" : "apps"}`}
                data-desktop-folder={folder.folderId}
                className="flex w-[76px] touch-none flex-col items-center rounded-xl px-1 py-1.5 outline-none"
                onClick={() => setSelected(folder.folderId)}
                onDoubleClick={() => controller.setOpenFolderId(folder.folderId)}
                onKeyDown={(event) => {
                  if (openContextMenuFromKeyboard(event)) return;
                  if (event.key === "Enter") controller.setOpenFolderId(folder.folderId);
                }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  const target = event.currentTarget.parentElement as HTMLElement;
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  const source = event.currentTarget;
                  const startX = event.clientX;
                  const startY = event.clientY;
                  const move = (moveEvent: PointerEvent) => {
                    target.style.left = `${Math.max(0, folder.x + moveEvent.clientX - startX)}px`;
                    target.style.top = `${offsetY + Math.max(0, folder.y + moveEvent.clientY - startY)}px`;
                  };
                  const up = (upEvent: PointerEvent) => {
                    source.removeEventListener("pointermove", move);
                    source.removeEventListener("pointerup", up);
                    target.style.left = `${folder.x}px`;
                    target.style.top = `${folder.y + offsetY}px`;
                    const dx = upEvent.clientX - startX;
                    const dy = upEvent.clientY - startY;
                    if (Math.abs(dx) + Math.abs(dy) > 3) controller.moveFolder(folder.folderId, { x: folder.x + dx, y: folder.y + dy });
                  };
                  source.addEventListener("pointermove", move);
                  source.addEventListener("pointerup", up);
                }}
              >
                <DesktopFolderTile
                  folder={folder}
                  apps={apps}
                  tilePx={tilePx}
                  dragOver={dragOverFolderId === folder.folderId}
                  selected={selected === folder.folderId}
                  labelStyle={labelStyle}
                />
              </button>
            </DesktopContextMenu>
          )}
        </div>
      ))}
      {openFolder ? <DesktopFolderPopover folder={openFolder} controller={controller} apps={apps} zIndex={popoverZIndex} offsetY={offsetY} /> : null}
      {controller.notice ? (
        <DesktopUndoToast pending={{ id: 0, message: controller.notice }} onDismiss={controller.dismissNotice} zIndex={popoverZIndex} slot={2} />
      ) : null}
    </>
  );
}

/** "Move to folder ›" items for an app (D-1); empty when there are no other folders. */
export function moveToFolderMenuItems(controller: DesktopFoldersController, path: string): DesktopMenuItem[] {
  return controller.folders
    .filter((folder) => !folder.items.includes(path))
    .map((folder) => ({
      kind: "action" as const,
      id: `move-to-${folder.folderId}`,
      label: folder.name,
      onSelect: () => { void controller.moveIntoFolder(folder.folderId, path); },
    }));
}
