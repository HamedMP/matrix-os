import { useState, type PointerEvent } from "react";
import { dockPane } from "./dock";
import type { DropZone } from "./rearrange";

const zoneAt = (x: number, y: number): DropZone => {
  const edge = Math.min(x, 1 - x, y, 1 - y);
  if (edge > 0.25) return "swap";
  if (edge === x) return "left";
  if (edge === 1 - x) return "right";
  return edge === y ? "up" : "down";
};

const hit = (event: PointerEvent<HTMLDivElement>, id: string) => {
  const pane = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-pane-id]");
  if (!(pane instanceof HTMLElement) || !event.currentTarget.contains(pane)) return null;
  const target = pane.dataset.paneId;
  if (!target || target === id) return null;
  const r = pane.getBoundingClientRect();
  return { target, zone: zoneAt((event.clientX - r.left) / r.width, (event.clientY - r.top) / r.height) };
};

type Drag = { id: string; pointer: number; destination: ReturnType<typeof hit> };

export const indicators: Record<DropZone, string> = {
  left: "inset-y-1 left-1 w-1/2",
  right: "inset-y-1 right-1 w-1/2",
  up: "inset-x-1 top-1 h-1/2",
  down: "inset-x-1 bottom-1 h-1/2",
  swap: "inset-1",
};

export const useDock = (key: string, enabled: boolean) => {
  const [drag, setDrag] = useState<Drag | null>(null);
  return {
    destination: drag?.destination,
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (
          !enabled ||
          event.button !== 0 ||
          !(event.target instanceof Element) ||
          event.target.closest("button,input")
        )
          return;
        const pane = event.target.closest("header")?.closest("[data-pane-id]");
        if (!(pane instanceof HTMLElement) || !pane.dataset.paneId) return;
        setDrag({ id: pane.dataset.paneId, pointer: event.pointerId, destination: null });
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        if (!drag || event.pointerId !== drag.pointer) return;
        if (!event.buttons) return setDrag(null);
        if (!event.currentTarget.hasPointerCapture(drag.pointer)) event.currentTarget.setPointerCapture(drag.pointer);
        const destination = hit(event, drag.id);
        if (destination?.target !== drag.destination?.target || destination?.zone !== drag.destination?.zone)
          setDrag({ ...drag, destination });
      },
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
        if (!drag || event.pointerId !== drag.pointer) return;
        setDrag(null);
        const destination = hit(event, drag.id);
        if (destination) dockPane(key, drag.id, destination.target, destination.zone);
      },
      onLostPointerCapture: () => setDrag(null),
      onPointerCancel: () => setDrag(null),
    },
  };
};
