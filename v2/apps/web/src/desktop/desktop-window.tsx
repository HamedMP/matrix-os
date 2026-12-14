import { WindowFrame } from "@mos/ui/components/window-frame";
import { useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";

import type { MatrixApp } from "../apps/registry";
import { DesktopSettings } from "./desktop-settings";
import { animateWindowIn, animateWindowOut, animateZoom } from "./motion";
import {
  clampPosition,
  closeWindow,
  consumeFresh,
  focusWindow,
  minimizeWindow,
  moveWindow,
  toggleZoom,
  zoomedFrame,
  type Area,
  type WindowRecord,
} from "./windows";

type Drag = { pointerId: number; offsetX: number; offsetY: number; x: number; y: number; moved: boolean };

type DesktopWindowProps = {
  readonly record: WindowRecord;
  readonly app: MatrixApp;
  readonly focused: boolean;
  readonly hidden?: boolean;
  readonly layer: number;
  readonly area: Area;
};

const onControl = (target: EventTarget) => target instanceof Element && target.closest("button") !== null;

export const DesktopWindow = ({ record, app, focused, hidden = false, layer, area }: DesktopWindowProps) => {
  const frame = useRef<HTMLElement>(null);
  const drag = useRef<Drag | null>(null);
  const leaving = useRef(false);
  const position = clampPosition(record, record.x, record.y, area);
  const bounds = record.maximized ? zoomedFrame(area) : { ...position, width: record.width, height: record.height };

  useLayoutEffect(() => {
    const element = frame.current;
    if (record.minimized || !element || !consumeFresh(record.id)) return;
    leaving.current = false;
    element.focus({ preventScroll: true });
    void animateWindowIn(element);
  }, [record.id, record.minimized]);

  const leave = async (origin: string, finish: () => void) => {
    const element = frame.current;
    if (!element || leaving.current) return;
    leaving.current = true;
    await animateWindowOut(element, origin);
    finish();
  };

  const zoom = () => {
    const element = frame.current;
    const from = element?.getBoundingClientRect();
    flushSync(() => toggleZoom(record.id));
    if (element && from) void animateZoom(element, from);
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || onControl(event.target)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - bounds.x,
      offsetY: event.clientY - bounds.y,
      x: bounds.x,
      y: bounds.y,
      moved: false,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const current = drag.current;
    const element = frame.current;
    if (!current || !element || current.pointerId !== event.pointerId) return;
    if (record.maximized && !current.moved) {
      const travel = Math.hypot(
        event.clientX - current.x - current.offsetX,
        event.clientY - current.y - current.offsetY,
      );
      if (travel < 4) return;
      const offsetX = Math.round(((event.clientX - bounds.x) / bounds.width) * record.width);
      const next = clampPosition(record, event.clientX - offsetX, event.clientY - current.offsetY, area);
      drag.current = { ...current, ...next, offsetX, moved: true };
      moveWindow(record.id, next.x, next.y);
      return;
    }
    const next = clampPosition(record, event.clientX - current.offsetX, event.clientY - current.offsetY, area);
    drag.current = { ...current, ...next, moved: true };
    element.style.translate = `${next.x}px ${next.y}px`;
  };

  const endDrag = (event: PointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (current.moved) moveWindow(record.id, current.x, current.y);
  };

  const onDoubleClick = (event: MouseEvent<HTMLElement>) => {
    if (!onControl(event.target)) zoom();
  };

  const Content = app.id === "settings" ? DesktopSettings : app.component;

  return (
    <div className={record.minimized || hidden ? "hidden" : "contents"}>
      <WindowFrame
        ref={frame}
        title={app.name}
        icon={app.icon}
        focused={focused}
        zoomed={record.maximized}
        x={bounds.x}
        y={bounds.y}
        width={bounds.width}
        height={bounds.height}
        layer={layer}
        onFocus={() => focusWindow(record.id)}
        onClose={() => void leave("50% 50%", () => closeWindow(record.id))}
        onMinimize={() => void leave("50% 100%", () => minimizeWindow(record.id))}
        onZoom={zoom}
        header={{ onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag, onDoubleClick }}
      >
        <Content windowId={record.id} />
      </WindowFrame>
    </div>
  );
};
