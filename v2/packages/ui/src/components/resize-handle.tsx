import { useRef, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "../lib/utils";

type ResizeHandleProps = {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onPreview: (value: number) => void;
  readonly onCommit: (value: number) => void;
  readonly onReset: () => void;
  readonly onResizingChange?: (resizing: boolean) => void;
  readonly side?: "start" | "end";
  readonly className?: string;
};

const step = 16;

const ResizeHandle = ({
  label,
  value,
  min,
  max,
  onPreview,
  onCommit,
  onReset,
  onResizingChange,
  side = "start",
  className,
}: ResizeHandleProps) => {
  const grow = side === "start" ? 1 : -1;
  const drag = useRef<{ startX: number; startValue: number; current: number } | null>(null);
  const clamp = (next: number) => Math.min(max, Math.max(min, Math.round(next)));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startValue: value, current: value };
    onResizingChange?.(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active) return;
    active.current = clamp(active.startValue + (event.clientX - active.startX) * grow);
    onPreview(active.current);
  };

  const finish = () => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    onResizingChange?.(false);
    onCommit(active.current);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      onCommit(clamp(value + (event.key === "ArrowLeft" ? -step : step) * grow));
    } else if (event.key === "Enter") {
      event.preventDefault();
      onReset();
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      className={cn(
        "group relative w-2 cursor-col-resize touch-none outline-none select-none app-no-drag",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-transparent after:transition-[background-color] after:delay-150 after:duration-150",
        "hover:after:bg-input focus-visible:after:bg-ring active:after:bg-ring active:after:delay-0",
        className,
      )}
    />
  );
};

export { ResizeHandle };
