import { useCanvasTransform } from "@/hooks/useCanvasTransform";
import { useWindowManager } from "@/hooks/useWindowManager";

/** Zoom and pan so every open (not minimized) Canvas window fits the visible board. */
export function fitAllCanvasWindows(): void {
  const windows = useWindowManager.getState().windows.filter((w) => !w.minimized);
  const { containerRect, fitAll } = useCanvasTransform.getState();
  fitAll(
    windows.map((w) => ({ x: w.x, y: w.y, width: w.width, height: w.height })),
    containerRect?.width ?? window.innerWidth,
    containerRect?.height ?? window.innerHeight,
  );
}

/** Drop a text label at the centre of the visible board. */
export function addCanvasLabelAtViewportCenter(createLabel: (text: string, x: number, y: number) => unknown): void {
  const { containerRect, screenToCanvas } = useCanvasTransform.getState();
  const cx = (containerRect?.left ?? 0) + (containerRect?.width ?? window.innerWidth) / 2;
  const cy = (containerRect?.top ?? 0) + (containerRect?.height ?? window.innerHeight) / 2;
  const center = screenToCanvas(cx, cy);
  createLabel("Label", center.x, center.y);
}
