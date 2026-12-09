"use client";

import { useRef, useCallback, useEffect } from "react";
import { useCanvasTransform } from "@/hooks/useCanvasTransform";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useCanvasGroups } from "@/stores/canvas-groups";

const SM_W = 120;
const SM_H = 84;
const LG_W = 280;
const LG_H = 196;
const MINIMAP_PADDING = 20;

interface WorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

function computeWorldBounds(
  windows: { x: number; y: number; width: number; height: number }[],
  viewportRect: { x: number; y: number; w: number; h: number },
): WorldBounds {
  let minX = viewportRect.x;
  let minY = viewportRect.y;
  let maxX = viewportRect.x + viewportRect.w;
  let maxY = viewportRect.y + viewportRect.h;

  for (const w of windows) {
    minX = Math.min(minX, w.x);
    minY = Math.min(minY, w.y);
    maxX = Math.max(maxX, w.x + w.width);
    maxY = Math.max(maxY, w.y + w.height);
  }

  minX -= MINIMAP_PADDING;
  minY -= MINIMAP_PADDING;
  maxX += MINIMAP_PADDING;
  maxY += MINIMAP_PADDING;

  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function projectWorld(world: WorldBounds, width: number, height: number) {
  const scale = Math.min((width - 8) / world.width, (height - 8) / world.height);
  return {
    scale,
    offsetX: (width - world.width * scale) / 2,
    offsetY: (height - world.height * scale) / 2,
  };
}

// Figma 8.6 `3064:22245`: a 180 x 110 card with 8 px padding, 12 px above the zoom pill.
const STUDIO_CARD_W = 180;
const STUDIO_CARD_H = 110;
const STUDIO_W = STUDIO_CARD_W - 16;
const STUDIO_H = STUDIO_CARD_H - 16;

/**
 * Canvas overview. `studio` (WS-9, `studio_v2_ws9`) draws the Figma 8.6 card in theme colours at
 * the bottom right; without it the dark hover-to-enlarge minimap stays as it was.
 */
export function CanvasMinimap({ studio = false }: { studio?: boolean } = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isDragging = useRef(false);

  const dprRef = useRef(1);
  const drawW = studio ? STUDIO_W : LG_W;
  const drawH = studio ? STUDIO_H : LG_H;

  // Set canvas dimensions once on mount
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    dprRef.current = dpr;
    canvas.width = drawW * dpr;
    canvas.height = drawH * dpr;
  }, [drawW, drawH]);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity required: `draw` is passed to useCanvasTransform/useWindowManager/useCanvasGroups `.subscribe(draw)` and is the dependency of the subscription effect below. A fresh identity each render would re-subscribe every render (and leak/replace the store listeners).
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = dprRef.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, drawW, drawH);

    // Studio: the card behind the canvas is the background, and ink follows the theme's foreground.
    const ink = studio ? getComputedStyle(canvas).color : null;
    if (!ink) {
      ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
      ctx.roundRect(0, 0, drawW, drawH, 8);
      ctx.fill();
    }

    const { zoom, panX, panY, screenToCanvas, containerRect } = useCanvasTransform.getState();
    const windows = useWindowManager.getState().windows.filter((w) => !w.minimized);
    const groups = useCanvasGroups.getState().groups;

    // Viewport rect in canvas coords — use container bounds, not window bounds
    const cLeft = containerRect?.left ?? 0;
    const cTop = containerRect?.top ?? 0;
    const cRight = cLeft + (containerRect?.width ?? window.innerWidth);
    const cBottom = cTop + (containerRect?.height ?? window.innerHeight);
    const topLeft = screenToCanvas(cLeft, cTop);
    const bottomRight = screenToCanvas(cRight, cBottom);
    const viewportRect = {
      x: topLeft.x,
      y: topLeft.y,
      w: bottomRight.x - topLeft.x,
      h: bottomRight.y - topLeft.y,
    };

    const world = computeWorldBounds(windows, viewportRect);
    if (world.width === 0 || world.height === 0) return;

    const { scale, offsetX, offsetY } = projectWorld(world, drawW, drawH);

    const toMinimap = (x: number, y: number) => ({
      x: (x - world.minX) * scale + offsetX,
      y: (y - world.minY) * scale + offsetY,
    });

    // Draw group outlines
    for (const group of groups) {
      const bounds = useCanvasGroups.getState().getGroupBounds(group.id);
      if (!bounds) continue;
      const pos = toMinimap(bounds.x, bounds.y);
      ctx.strokeStyle = group.color + "80";
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.strokeRect(pos.x, pos.y, bounds.width * scale, bounds.height * scale);
      ctx.setLineDash([]);
    }

    // Draw window rectangles
    for (const win of windows) {
      const pos = toMinimap(win.x, win.y);
      if (ink) {
        ctx.globalAlpha = 0.1;
        ctx.fillStyle = ink;
        ctx.beginPath();
        ctx.roundRect(pos.x, pos.y, win.width * scale, win.height * scale, 4);
        ctx.fill();
        ctx.globalAlpha = 1;
        continue;
      }
      ctx.fillStyle = "rgba(148, 163, 184, 0.5)";
      ctx.fillRect(pos.x, pos.y, win.width * scale, win.height * scale);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.8)";
      ctx.lineWidth = 0.5;
      ctx.strokeRect(pos.x, pos.y, win.width * scale, win.height * scale);
    }

    // Draw viewport indicator
    const vpPos = toMinimap(viewportRect.x, viewportRect.y);
    ctx.strokeStyle = ink ?? "rgba(255, 255, 255, 0.8)";
    ctx.lineWidth = 1.5;
    if (ink) {
      ctx.beginPath();
      ctx.roundRect(vpPos.x, vpPos.y, viewportRect.w * scale, viewportRect.h * scale, 4);
      ctx.stroke();
    } else {
      ctx.strokeRect(vpPos.x, vpPos.y, viewportRect.w * scale, viewportRect.h * scale);
    }
  }, [studio, drawW, drawH]);

  // Redraw on store changes
  useEffect(() => {
    draw();
    const unsubTransform = useCanvasTransform.subscribe(draw);
    const unsubWindows = useWindowManager.subscribe(draw);
    const unsubGroups = useCanvasGroups.subscribe(draw);
    return () => {
      unsubTransform();
      unsubWindows();
      unsubGroups();
    };
  }, [draw]);

  const navigateToPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;

    const { zoom, screenToCanvas, containerRect } = useCanvasTransform.getState();
    const windows = useWindowManager.getState().windows.filter((w) => !w.minimized);
    const cLeft = containerRect?.left ?? 0;
    const cTop = containerRect?.top ?? 0;
    const cW = containerRect?.width ?? window.innerWidth;
    const cH = containerRect?.height ?? window.innerHeight;
    const topLeft = screenToCanvas(cLeft, cTop);
    const bottomRight = screenToCanvas(cLeft + cW, cTop + cH);
    const viewportRect = {
      x: topLeft.x,
      y: topLeft.y,
      w: bottomRight.x - topLeft.x,
      h: bottomRight.y - topLeft.y,
    };

    const world = computeWorldBounds(windows, viewportRect);
    if (world.width === 0 || world.height === 0) return;

    const { scale, offsetX, offsetY } = projectWorld(world, drawW, drawH);

    // Convert minimap coords to canvas coords
    const canvasX = (mx - offsetX) / scale + world.minX;
    const canvasY = (my - offsetY) / scale + world.minY;

    // Center viewport on this point
    const panX = cW / (2 * zoom) - canvasX;
    const panY = cH / (2 * zoom) - canvasY;
    useCanvasTransform.getState().setPan(panX, panY);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    isDragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    navigateToPoint(e.clientX, e.clientY);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!isDragging.current) return;
    navigateToPoint(e.clientX, e.clientY);
  };

  if (studio) {
    return (
      <section
        aria-label="Minimap"
        className="absolute bottom-[60px] right-4 z-50 rounded-[10px] border border-border bg-card p-2 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
        style={{ width: STUDIO_CARD_W, height: STUDIO_CARD_H }}
      >
        <canvas
          ref={canvasRef}
          width={STUDIO_W}
          height={STUDIO_H}
          className="block cursor-crosshair text-foreground"
          style={{ width: STUDIO_W, height: STUDIO_H }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => {
            isDragging.current = false;
          }}
        />
      </section>
    );
  }

  return (
    <div
      className="absolute bottom-3 right-3 z-50 group/minimap"
      style={{ width: SM_W, height: SM_H }}
    >
      <canvas
        ref={canvasRef}
        width={LG_W}
        height={LG_H}
        className="absolute bottom-0 right-0 rounded-lg cursor-crosshair opacity-60 group-hover/minimap:opacity-100 transition-all duration-300 ease-out"
        style={{
          width: SM_W,
          height: SM_H,
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerEnter={(e) => {
          const el = e.currentTarget;
          el.style.width = `${LG_W}px`;
          el.style.height = `${LG_H}px`;
        }}
        onPointerLeave={(e) => {
          if (isDragging.current) return;
          const el = e.currentTarget;
          el.style.width = `${SM_W}px`;
          el.style.height = `${SM_H}px`;
        }}
        onPointerUp={() => {
          isDragging.current = false;
        }}
      />
    </div>
  );
}
