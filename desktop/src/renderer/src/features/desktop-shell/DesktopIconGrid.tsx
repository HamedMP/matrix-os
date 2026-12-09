import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  DESKTOP_ICON_TILE_PX,
  DesktopContextMenu,
  NewAppBadge,
  buildAppMenuItems,
  openContextMenuFromKeyboard,
  type DesktopMenuItem,
} from "@matrix-os/ui/desktop";
import type { DesktopIconSize } from "@matrix-os/contracts";
import DesktopAppIcon from "./DesktopAppIcon";
import type { DesktopAppConfig } from "./desktop-apps";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import type { DesktopIconPlacement } from "../../stores/desktop-icons";

export interface DesktopDestination extends Omit<DesktopAppConfig, "id"> {
  id: string;
  iconUrl?: string;
  open: () => void;
}

export default function DesktopIconGrid({
  destinations,
  placements,
  onMove,
  onRemove,
  menuItemsFor,
  iconSize = "m",
  onDragAt,
  children,
  badgeFor,
  onOpened,
  onMenuOpenChange,
}: {
  destinations: DesktopDestination[];
  placements: DesktopIconPlacement[];
  onMove: (path: string, x: number, y: number) => void;
  onRemove: (path: string) => void;
  /** The shared D-1 app menu; without it the icon offers Open and Remove. */
  menuItemsFor?: (destination: DesktopDestination) => DesktopMenuItem[];
  iconSize?: DesktopIconSize;
  /** Where the dragged icon is now, or null when the drag ends (folder drag-over). */
  onDragAt?: (point: { x: number; y: number } | null) => void;
  /** Extra layers on the same grid, such as folders. */
  children?: ReactNode;
  /** D-9: the "New" badge of a just-created app. */
  badgeFor?: (path: string) => boolean;
  /** Called before an icon opens its app (clears the badge). */
  onOpened?: (path: string) => void;
  /** Electron: lets the shell hold a renderer overlay lease while a menu is open. */
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const layerRef = useRef<HTMLElement>(null);
  const tilePx = DESKTOP_ICON_TILE_PX[iconSize];

  useEffect(() => {
    const clearSelection = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || layerRef.current?.contains(target)) return;
      setSelectedId(null);
    };
    document.addEventListener("pointerdown", clearSelection);
    return () => document.removeEventListener("pointerdown", clearSelection);
  }, []);

  return (
    <nav
      ref={layerRef}
      aria-label="Desktop apps"
      className="pointer-events-none absolute inset-0 overflow-auto"
      style={{ zIndex: DESKTOP_Z_INDEX.nativeDesktopIcons }}
    >
      {placements.map((placement) => {
        const destination = destinations.find((candidate) => candidate.path === placement.path);
        if (!destination) return null;
        const selected = selectedId === destination.id;
        const items = menuItemsFor?.(destination)
          ?? buildAppMenuItems(destination.name, { open: destination.open, remove: () => onRemove(placement.path) });
        return (
          <DesktopContextMenu key={destination.id} items={items} label={destination.name} zIndex={DESKTOP_Z_INDEX.nativeDesktopLaunchpad} onOpenChange={onMenuOpenChange}>
          <button
            type="button"
            aria-label={destination.name}
            title={destination.name}
            data-selected={selected || undefined}
            className="pointer-events-auto group absolute flex w-[76px] touch-none flex-col items-center gap-1.5 rounded-xl px-1 py-1.5 outline-none transition-colors hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] data-[selected]:bg-[var(--bg-selected)]"
            style={{ left: placement.x, top: placement.y }}
            onClick={() => setSelectedId(destination.id)}
            onDoubleClick={() => { onOpened?.(placement.path); destination.open(); }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              const startX = event.clientX;
              const startY = event.clientY;
              const pointerId = event.pointerId;
              event.currentTarget.setPointerCapture?.(pointerId);
              const target = event.currentTarget;
              const move = (moveEvent: PointerEvent) => {
                target.style.left = `${Math.max(0, placement.x + moveEvent.clientX - startX)}px`;
                target.style.top = `${Math.max(0, placement.y + moveEvent.clientY - startY)}px`;
                onDragAt?.({ x: placement.x + moveEvent.clientX - startX, y: placement.y + moveEvent.clientY - startY });
              };
              const up = (upEvent: PointerEvent) => {
                target.removeEventListener("pointermove", move);
                target.removeEventListener("pointerup", up);
                const dx = upEvent.clientX - startX;
                const dy = upEvent.clientY - startY;
                // React writes the new position; a drop that changes nothing must not leave the dragged one.
                target.style.left = `${placement.x}px`;
                target.style.top = `${placement.y}px`;
                onDragAt?.(null);
                if (Math.abs(dx) + Math.abs(dy) > 3) {
                  onMove(placement.path, Math.max(0, placement.x + dx), Math.max(0, placement.y + dy));
                }
              };
              target.addEventListener("pointermove", move);
              target.addEventListener("pointerup", up);
            }}
            onKeyDown={(event) => {
              if (openContextMenuFromKeyboard(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                onOpened?.(placement.path);
                destination.open();
              } else if (event.key === "Escape") {
                setSelectedId(null);
              }
            }}
          >
            {destination.iconUrl ? (
              <img
                src={destination.iconUrl}
                alt=""
                className="object-contain drop-shadow-[0_4px_7px_rgba(0,0,0,0.16)] transition-transform duration-150 group-hover:-translate-y-0.5"
                style={{ width: tilePx, height: tilePx }}
                draggable={false}
              />
            ) : (
              <DesktopAppIcon
                name={destination.name}
                icon={<destination.icon size={24} aria-hidden="true" />}
                color={destination.color ?? "var(--bg-surface)"}
                iconColor={destination.iconColor ?? "var(--accent)"}
                className="relative rounded-[14px] border shadow-[var(--shadow-2)] transition-transform duration-150 group-hover:-translate-y-0.5"
                style={{ borderColor: "var(--border-subtle)", width: tilePx, height: tilePx }}
              />
            )}
            <span
              data-desktop-icon-label
              className="line-clamp-2 max-w-full break-words text-center text-[12px] leading-4 font-medium"
              style={{
                color: "#fff",
                textShadow: "0 1px 2px rgba(0, 0, 0, 0.95), 0 0 3px rgba(0, 0, 0, 0.8)",
              }}
            >
              {destination.name}
            </span>
            {badgeFor?.(placement.path) ? <NewAppBadge /> : null}
          </button>
          </DesktopContextMenu>
        );
      })}
      {children}
    </nav>
  );
}
