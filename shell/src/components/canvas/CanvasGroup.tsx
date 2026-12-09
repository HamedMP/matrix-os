"use client";

import { type CSSProperties, useRef } from "react";
import { useCanvasGroups, type CanvasGroup } from "@/stores/canvas-groups";
import { useCanvasTransform } from "@/hooks/useCanvasTransform";
import { useWindowManager } from "@/hooks/useWindowManager";

interface CanvasGroupProps {
  group: CanvasGroup;
  /** Figma 8.6 group (WS-9, `studio_v2_ws9`): a dashed frame with a label pill; null hides an unknown computer. */
  studio?: { computerName: string | null };
}

const GROUP_RECT_BASE_STYLE: CSSProperties = {
  zIndex: 0,
  pointerEvents: "auto",
};

export function CanvasGroupRect({ group, studio }: CanvasGroupProps) {
  const bounds = useCanvasGroups((s) => s.getGroupBounds)(group.id);
  const deleteGroup = useCanvasGroups((s) => s.deleteGroup);
  const fitAll = useCanvasTransform((s) => s.fitAll);
  const moveWindow = useWindowManager((s) => s.moveWindow);
  const windows = useWindowManager((s) => s.windows);

  const dragRef = useRef<{ startX: number; startY: number; memberPositions: Map<string, { x: number; y: number }> } | null>(null);
  const zoom = useCanvasTransform((s) => s.zoom);

  const onHeaderDragStart = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const windowsById = new Map(windows.map((w) => [w.id, w]));
    const memberPositions = new Map<string, { x: number; y: number }>();
    for (const winId of group.windowIds) {
      const win = windowsById.get(winId);
      if (win) memberPositions.set(winId, { x: win.x, y: win.y });
    }
    dragRef.current = { startX: e.clientX, startY: e.clientY, memberPositions };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onHeaderDragMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const dx = (e.clientX - dragRef.current.startX) / zoom;
    const dy = (e.clientY - dragRef.current.startY) / zoom;
    for (const [winId, orig] of dragRef.current.memberPositions) {
      moveWindow(winId, orig.x + dx, orig.y + dy);
    }
  };

  const onHeaderDragEnd = () => {
    dragRef.current = null;
  };

  const onDoubleClick = () => {
    const memberWindows = windows.filter((w) => group.windowIds.includes(w.id));
    if (memberWindows.length === 0) return;
    const cRect = useCanvasTransform.getState().containerRect;
    fitAll(
      memberWindows.map((w) => ({ x: w.x, y: w.y, width: w.width, height: w.height })),
      cRect?.width ?? window.innerWidth,
      cRect?.height ?? window.innerHeight,
    );
  };

  if (!bounds) return null;

  if (studio) {
    const count = group.windowIds.filter((id) => windows.some((w) => w.id === id)).length;
    const meta = [count === 1 ? "1 window" : `${count} windows`, studio.computerName].filter(Boolean).join(" · ");
    return (
      <div
        data-canvas-group={group.id}
        className="absolute rounded-2xl border border-dashed border-foreground/25"
        style={{ ...GROUP_RECT_BASE_STYLE, left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
      >
        <div
          role="group"
          aria-label={group.label}
          className="group/label absolute -top-[13px] left-3.5 flex h-[26px] cursor-grab select-none items-center gap-1.5 rounded-full border border-border bg-card px-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] active:cursor-grabbing"
          onPointerDown={onHeaderDragStart}
          onPointerMove={onHeaderDragMove}
          onPointerUp={onHeaderDragEnd}
          onDoubleClick={onDoubleClick}
        >
          <span className="whitespace-nowrap text-xs font-medium tracking-[0.01em] text-foreground">{group.label}</span>
          <span className="whitespace-nowrap text-[11px] tracking-[0.01em] text-muted-foreground">{meta}</span>
          <button
            type="button"
            aria-label={`Ungroup ${group.label}`}
            title="Ungroup"
            className="ml-0.5 rounded-full px-1 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/label:opacity-100"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              deleteGroup(group.id);
            }}
          >
            ×
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-canvas-group={group.id}
      className="absolute rounded-xl border-2 border-dashed"
      style={{
        ...GROUP_RECT_BASE_STYLE,
        left: bounds.x,
        top: bounds.y,
        width: bounds.width,
        height: bounds.height,
        borderColor: group.color,
        backgroundColor: `${group.color}08`,
      }}
    >
      <div
        className="flex items-center gap-2 px-3 py-1.5 cursor-grab active:cursor-grabbing select-none"
        style={{
          backgroundColor: `${group.color}20`,
          borderRadius: "10px 10px 0 0",
        }}
        onPointerDown={onHeaderDragStart}
        onPointerMove={onHeaderDragMove}
        onPointerUp={onHeaderDragEnd}
        onDoubleClick={onDoubleClick}
      >
        <div className="size-2.5 rounded-full" style={{ backgroundColor: group.color }} />
        <span className="text-xs font-medium text-foreground/80">{group.label}</span>
        <button
          type="button"
          className="ml-auto text-xs text-muted-foreground/60 hover:text-foreground transition-colors"
          onClick={(e) => {
            e.stopPropagation();
            deleteGroup(group.id);
          }}
        >
          x
        </button>
      </div>
    </div>
  );
}
