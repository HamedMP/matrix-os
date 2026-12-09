"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useWindowManager } from "@/hooks/useWindowManager";
import type { AppEntry, AppWindow } from "@/hooks/useWindowManager";
import { useCanvasTransform } from "@/hooks/useCanvasTransform";
import { useCanvasGroups } from "@/stores/canvas-groups";
import { useCanvasLabels } from "@/stores/canvas-labels";
import { CanvasTransform } from "./CanvasTransform";
import { CanvasWindow } from "./CanvasWindow";
import { CanvasGroupRect } from "./CanvasGroup";
import { CanvasTextLabel } from "./CanvasTextLabel";
import { SelectionRect } from "./SelectionRect";
import { autoArrangeWindows } from "./canvas-auto-arrange";
import { CanvasMinimap } from "./CanvasMinimap";
import { CanvasZoomControls } from "./CanvasStudioControls";
import { CanvasStudioBoardTools } from "./CanvasToolbar";
import { fitAllCanvasWindows } from "./canvas-view-actions";

const GROUP_COLORS = ["#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899"];
const APP_HYDRATION_MARGIN_PX = 320;

interface CanvasRendererProps {
  children?: ReactNode;
  apps?: AppEntry[];
  /** Figma 8.6 board chrome (WS-9, `studio_v2_ws9`): tools bottom-centre, zoom and minimap bottom-right. */
  studio?: { onNewApp: () => void; onOpenApps: () => void; onAskMatrix: () => void; computerName?: string | null };
}

interface CanvasWindowMountProps {
  win: AppWindow;
  focusedWindowId: string | null;
  zoom: number;
  panX: number;
  panY: number;
  viewportWidth: number;
  viewportHeight: number;
  iconUrl?: string;
}

export function shouldHydrateCanvasWindow(input: {
  window: { x: number; y: number; width: number; height: number; path: string; minimized?: boolean };
  focusedWindowId: string | null;
  windowId: string;
  zoom: number;
  panX: number;
  panY: number;
  viewportWidth: number;
  viewportHeight: number;
  hydratedOnce?: boolean;
}): boolean {
  if (input.hydratedOnce) return true;
  if (input.window.path.startsWith("__")) return true;
  if (input.focusedWindowId === input.windowId) return true;

  const left = (input.window.x + input.panX) * input.zoom;
  const top = (input.window.y + input.panY) * input.zoom;
  const right = left + input.window.width * input.zoom;
  const bottom = top + input.window.height * input.zoom;
  return (
    right >= -APP_HYDRATION_MARGIN_PX &&
    bottom >= -APP_HYDRATION_MARGIN_PX &&
    left <= input.viewportWidth + APP_HYDRATION_MARGIN_PX &&
    top <= input.viewportHeight + APP_HYDRATION_MARGIN_PX
  );
}

export function CanvasRenderer({ children, apps = [], studio }: CanvasRendererProps = {}) {
  const windows = useWindowManager((s) => s.windows);
  const focusedWindowId = useWindowManager((s) => s.focusedWindowId);
  const clearFocus = useWindowManager((s) => s.clearFocus);
  const zoom = useCanvasTransform((s) => s.zoom);
  const panX = useCanvasTransform((s) => s.panX);
  const panY = useCanvasTransform((s) => s.panY);
  const containerRect = useCanvasTransform((s) => s.containerRect);
  const groups = useCanvasGroups((s) => s.groups);
  const createGroup = useCanvasGroups((s) => s.createGroup);
  const addToGroup = useCanvasGroups((s) => s.addToGroup);
  const labels = useCanvasLabels((s) => s.labels);
  const viewportWidth = containerRect?.width ?? (typeof window !== "undefined" ? window.innerWidth : 0);
  const viewportHeight = containerRect?.height ?? (typeof window !== "undefined" ? window.innerHeight : 0);

  const onSelect = (windowIds: string[]) => {
    if (windowIds.length < 2) return;
    const color = GROUP_COLORS[groups.length % GROUP_COLORS.length];
    const label = `Group ${groups.length + 1}`;
    const groupId = createGroup(label, color);
    for (const winId of windowIds) {
      addToGroup(groupId, winId);
    }
  };

  const createLabel = useCanvasLabels((s) => s.createLabel);
  const screenToCanvas = useCanvasTransform((s) => s.screenToCanvas);

  const onCanvasDoubleClick = (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    const canvas = screenToCanvas(e.clientX, e.clientY);
    createLabel("Label", canvas.x, canvas.y);
  };

  // Minimized windows stay mounted (display:none in CanvasWindow) so their
  // iframe / terminal state survives a minimize -> restore round-trip. Offscreen
  // non-built-in app windows can still defer at boot via shouldHydrateCanvasWindow.
  // We still derive a visible-windows list for empty-state and fit-all logic.
  const visibleWindows = windows.filter((w) => !w.minimized);

  // Keyboard shortcuts for canvas mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      const key = e.key;

      if (key === "k" && e.shiftKey) {
        e.preventDefault();
        autoArrangeWindows();
      } else if (key === "0") {
        e.preventDefault();
        fitAllCanvasWindows();
      } else if (key === "1") {
        e.preventDefault();
        useCanvasTransform.getState().resetZoom();
      } else if (key === "=" || key === "+") {
        e.preventDefault();
        useCanvasTransform.getState().zoomIn();
      } else if (key === "-") {
        e.preventDefault();
        useCanvasTransform.getState().zoomOut();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="relative w-full h-full">
      <CanvasTransform
        className="w-full h-full"
        onDoubleClick={onCanvasDoubleClick}
        panEnabled={!focusedWindowId}
        onBackgroundPointerDown={clearFocus}
      >
        <SelectionRect onSelect={onSelect} />
        {labels.map((label) => (
          <CanvasTextLabel key={label.id} label={label} />
        ))}
        {groups.map((group) => (
          <CanvasGroupRect key={group.id} group={group} studio={studio ? { computerName: studio.computerName ?? null } : undefined} />
        ))}
        {children}
        {windows.map((win) => {
          return (
            <CanvasWindowMount
              key={win.id}
              win={win}
              focusedWindowId={focusedWindowId}
              zoom={zoom}
              panX={panX}
              panY={panY}
              viewportWidth={viewportWidth}
              viewportHeight={viewportHeight}
              iconUrl={apps.find((app) => app.path === win.path)?.iconUrl}
            />
          );
        })}
      </CanvasTransform>
      {/* Outside the pan/zoom layer, so it centres on the visible board, not the content origin. */}
      {visibleWindows.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <p className={studio ? "text-sm text-muted-foreground" : "text-sm text-white/50 drop-shadow-md"}>
            No apps running. Try &quot;Build me a notes app&quot; in the chat.
          </p>
        </div>
      )}
      {studio ? (
        <>
          <CanvasMinimap studio />
          <CanvasStudioBoardTools onNewApp={studio.onNewApp} onOpenApps={studio.onOpenApps} onAskMatrix={studio.onAskMatrix} />
          <CanvasZoomControls />
        </>
      ) : (
        <CanvasMinimap />
      )}
    </div>
  );
}

function CanvasWindowMount({
  win,
  focusedWindowId,
  zoom,
  panX,
  panY,
  viewportWidth,
  viewportHeight,
  iconUrl,
}: CanvasWindowMountProps) {
  const shouldHydrateNow = shouldHydrateCanvasWindow({
    window: win,
    windowId: win.id,
    focusedWindowId,
    zoom,
    panX,
    panY,
    viewportWidth,
    viewportHeight,
  });
  const [hydratedOnce, setHydratedOnce] = useState(shouldHydrateNow);
  if (shouldHydrateNow && !hydratedOnce) {
    setHydratedOnce(true);
  }

  return (
    <CanvasWindow
      win={win}
      iconUrl={iconUrl}
      hidden={win.minimized}
      deferAppContent={!(shouldHydrateNow || hydratedOnce)}
    />
  );
}
