import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

type ResizeDividerProps = {
  readonly label: string;
  readonly onCommit: (height: number | null) => void;
};

type Drag = { id: number; offset: number; initial: number; current: number; original: string };

export const ResizeDivider = ({ label, onCommit }: ResizeDividerProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [range, setRange] = useState({ min: 0, max: 0, value: 0 });

  useLayoutEffect(() => {
    const handle = ref.current;
    const top = handle?.previousElementSibling;
    const bottom = handle?.nextElementSibling;
    if (!handle || !top || !bottom) return;
    const measure = () => {
      const min = Number.parseFloat(getComputedStyle(top).minHeight);
      const value = top.clientHeight;
      const max = Math.max(min, value + bottom.clientHeight - Number.parseFloat(getComputedStyle(bottom).minHeight));
      setRange({ min, max: Math.round(max), value });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(top);
    observer.observe(bottom);
    measure();
    return () => observer.disconnect();
  }, []);

  const clamp = (height: number) => Math.round(Math.max(range.min, Math.min(height, range.max)));
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    const handle = event.currentTarget;
    const top = handle.previousElementSibling;
    if (!(top instanceof HTMLElement)) return;
    handle.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      initial: top.clientHeight,
      offset: event.clientY - top.clientHeight,
      current: top.clientHeight,
      original: top.style.height,
    };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    const top = event.currentTarget.previousElementSibling;
    if (active?.id !== event.pointerId || !(top instanceof HTMLElement)) return;
    active.current = clamp(event.clientY - active.offset);
    top.style.height = `${active.current}px`;
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (active?.id !== event.pointerId) return;
    drag.current = null;
    const top = event.currentTarget.previousElementSibling;
    if (top instanceof HTMLElement) top.style.height = active.original;
    if (event.type === "pointerup" && active.current !== active.initial) onCommit(active.current);
  };

  const adjust = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.shiftKey ? 1 : 16;
    const keys: Record<string, number | null> = {
      ArrowUp: clamp(range.value - step),
      ArrowDown: clamp(range.value + step),
      Home: range.min,
      End: range.max,
      Enter: null,
    };
    if (!Object.hasOwn(keys, event.key)) return;
    const next = keys[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onCommit(next);
  };
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuenow={range.value}
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      aria-valuetext={`${range.value} pixels`}
      title={`${label} · ↑ ↓ · Double-click or Enter to reset`}
      tabIndex={0}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onLostPointerCapture={finish}
      onPointerCancel={finish}
      onDoubleClick={() => onCommit(null)}
      onKeyDown={adjust}
      className="z-2 mx-sidebar-inset flex h-2.25 shrink-0 cursor-row-resize touch-none items-end outline-none select-none app-no-drag after:h-px after:w-full after:bg-sidebar-line hover:after:bg-ring focus-visible:after:h-0.5 focus-visible:after:bg-ring active:after:bg-muted-foreground"
    />
  );
};
