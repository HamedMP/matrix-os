import { useCallback, useEffect, useRef, type Dispatch, type PointerEvent as ReactPointerEvent, type RefObject, type SetStateAction } from "react";
import type { BrainGraph } from "@matrix-os/contracts/brain";
import { hitTest, type Viewport } from "./graph-model.js";

export interface GraphHover { index: number; x: number; y: number }

interface GraphPointerOptions {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  graph: BrainGraph | null;
  positions: Float32Array | null;
  viewport: Viewport;
  setViewport: Dispatch<SetStateAction<Viewport>>;
  setHover: Dispatch<SetStateAction<GraphHover | null>>;
  setSelected: Dispatch<SetStateAction<string | null>>;
}

/** Pan by drag, zoom at the pointer, hover hit-testing and click-to-select on the graph canvas. */
export function useGraphPointer({ canvasRef, graph, positions, viewport, setViewport, setHover, setSelected }: GraphPointerOptions) {
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const pointFor = (event: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, vx: viewport.x, vy: viewport.y, moved: false };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = drag.current;
    if (active) {
      const dx = event.clientX - active.x;
      const dy = event.clientY - active.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) active.moved = true;
      if (active.moved) { setViewport((current) => ({ ...current, x: active.vx + dx, y: active.vy + dy })); return; }
    }
    if (!graph || !positions) return;
    const point = pointFor(event);
    const index = hitTest(graph.nodes, positions, viewport, point.x, point.y);
    setHover(index >= 0 ? { index, x: point.x, y: point.y } : null);
  };
  const onPointerCancel = () => { drag.current = null; setHover(null); };
  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = drag.current;
    drag.current = null;
    if (!active || active.moved || !graph || !positions) return;
    const point = pointFor(event);
    const index = hitTest(graph.nodes, positions, viewport, point.x, point.y);
    setSelected(index >= 0 ? graph.nodes[index]!.path : null);
  };
  const onWheel = useCallback((event: WheelEvent) => {
    event.preventDefault();
    const rect = (event.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    setViewport((current) => {
      const scale = Math.min(4, Math.max(0.2, current.scale * Math.exp(-event.deltaY * 0.0015)));
      return { scale, x: sx - ((sx - current.x) / current.scale) * scale, y: sy - ((sy - current.y) / current.scale) * scale };
    });
  }, [setViewport]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [onWheel, graph, canvasRef]);

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };
}
