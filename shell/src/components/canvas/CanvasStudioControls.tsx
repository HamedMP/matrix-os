"use client";

import type { ReactNode } from "react";
import { DropdownMenu as Menu } from "radix-ui";
import { useCanvasTransform } from "@/hooks/useCanvasTransform";
import { ArrowUp, CheckIcon, Hand, LayoutGrid, Maximize2, Minus, PencilIcon, Plus, Sparkles, Square } from "@/lib/hugeicons";
import { useDotGrid } from "../DotGrid";
import { autoArrangeWindows } from "./canvas-auto-arrange";
import { fitAllCanvasWindows } from "./canvas-view-actions";

// Figma 8.6 `3064:20248` (WS-9, `studio_v2_ws9`): tools float bottom-centre, zoom bottom-right.
const TOOL = "flex size-7 shrink-0 items-center justify-center rounded-lg text-foreground transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-foreground/10";
const ZOOM_TOOL = "flex size-6 shrink-0 items-center justify-center rounded-lg text-foreground transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const MENU_ITEM = "relative flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-[13px] outline-none data-[highlighted]:bg-foreground/5";

function ToolButton({ label, pressed, onClick, children }: { label: string; pressed?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick} className={TOOL}>
      {children}
    </button>
  );
}

function BoardMenu({ showTitles, onToggleShowTitles }: { showTitles: boolean; onToggleShowTitles: () => void }) {
  const gridEnabled = useDotGrid((s) => s.enabled);
  const toggleGrid = useDotGrid((s) => s.toggle);

  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <button type="button" aria-label="Board" title="Board" className={TOOL}>
          <Square className="size-4" aria-hidden="true" />
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          aria-label="Board"
          side="top"
          align="center"
          sideOffset={8}
          collisionPadding={8}
          className="z-[70] min-w-48 rounded-[10px] border border-border bg-card p-1 text-foreground shadow-[0_8px_24px_rgba(0,0,0,0.12),0_1px_2px_rgba(0,0,0,0.06)]"
        >
          <Menu.Item onSelect={autoArrangeWindows} className={MENU_ITEM}>
            <LayoutGrid className="size-3.5" aria-hidden="true" />
            Arrange windows
          </Menu.Item>
          <Menu.Separator className="my-1 h-px bg-border" />
          <Menu.CheckboxItem checked={gridEnabled} onCheckedChange={toggleGrid} className={`${MENU_ITEM} pl-7`}>
            <Menu.ItemIndicator className="absolute left-2 inline-flex items-center">
              <CheckIcon className="size-3.5" aria-hidden="true" />
            </Menu.ItemIndicator>
            Show dot grid
          </Menu.CheckboxItem>
          <Menu.CheckboxItem checked={showTitles} onCheckedChange={onToggleShowTitles} className={`${MENU_ITEM} pl-7`}>
            <Menu.ItemIndicator className="absolute left-2 inline-flex items-center">
              <CheckIcon className="size-3.5" aria-hidden="true" />
            </Menu.ItemIndicator>
            Show app titles
          </Menu.CheckboxItem>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export interface CanvasStudioActions {
  onNewApp: () => void;
  onOpenApps: () => void;
  onAskMatrix: () => void;
}

/**
 * The Canvas tool pill (Figma 8.6 `3064:22222`): select or pan, board options, a text label,
 * New app, Apps and Ask Matrix. The Desktop owns what New app, Apps and Ask Matrix open;
 * `CanvasStudioBoardTools` in CanvasToolbar supplies the canvas settings.
 */
export function CanvasStudioTools({
  panning,
  onToggleNavMode,
  showTitles,
  onToggleShowTitles,
  onAddLabel,
  onNewApp,
  onOpenApps,
  onAskMatrix,
}: CanvasStudioActions & {
  panning: boolean;
  onToggleNavMode: () => void;
  showTitles: boolean;
  onToggleShowTitles: () => void;
  onAddLabel: () => void;
}) {

  return (
    <div
      role="toolbar"
      aria-label="Canvas tools"
      className="absolute bottom-5 left-1/2 z-50 flex h-10 -translate-x-1/2 items-center gap-0.5 rounded-[14px] border border-border bg-card px-1.5 shadow-[0_8px_24px_rgba(0,0,0,0.12),0_1px_2px_rgba(0,0,0,0.06)]"
    >
      <ToolButton label={panning ? "Pan" : "Select"} pressed onClick={onToggleNavMode}>
        {panning ? <Hand className="size-4" aria-hidden="true" /> : <ArrowUp className="size-4" aria-hidden="true" />}
      </ToolButton>
      <BoardMenu showTitles={showTitles} onToggleShowTitles={onToggleShowTitles} />
      <ToolButton label="Add text label" onClick={onAddLabel}>
        <PencilIcon className="size-4" aria-hidden="true" />
      </ToolButton>
      <ToolButton label="New app" onClick={onNewApp}>
        <Plus className="size-4" aria-hidden="true" />
      </ToolButton>
      <div className="mx-px h-5 w-px shrink-0 bg-border" aria-hidden="true" />
      <ToolButton label="Apps" onClick={onOpenApps}>
        <LayoutGrid className="size-4" aria-hidden="true" />
      </ToolButton>
      <ToolButton label="Ask Matrix" onClick={onAskMatrix}>
        <Sparkles className="size-4" aria-hidden="true" />
      </ToolButton>
    </div>
  );
}

/** The bottom-right zoom pill (Figma 8.6 `3064:22244`). */
export function CanvasZoomControls() {
  const zoom = useCanvasTransform((s) => s.zoom);
  const zoomIn = useCanvasTransform((s) => s.zoomIn);
  const zoomOut = useCanvasTransform((s) => s.zoomOut);
  const resetZoom = useCanvasTransform((s) => s.resetZoom);

  return (
    <div
      role="group"
      aria-label="Zoom"
      className="absolute bottom-4 right-4 z-50 flex h-8 items-center gap-0.5 rounded-[10px] border border-border bg-card px-1 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
    >
      <button type="button" aria-label="Zoom out" title="Zoom out" onClick={zoomOut} className={ZOOM_TOOL}>
        <Minus className="size-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Reset zoom to 100%"
        title="Reset zoom to 100%"
        onClick={resetZoom}
        className="rounded-md px-0.5 text-xs font-medium leading-4 tracking-[0.01em] tabular-nums text-foreground hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" aria-label="Zoom in" title="Zoom in" onClick={zoomIn} className={ZOOM_TOOL}>
        <Plus className="size-3.5" aria-hidden="true" />
      </button>
      <button type="button" aria-label="Fit all" title="Fit all windows" onClick={fitAllCanvasWindows} className={ZOOM_TOOL}>
        <Maximize2 className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
