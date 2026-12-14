import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "../lib/utils";

type SplitDividerProps = {
  readonly label: string;
  readonly direction: "right" | "down";
  readonly ratio: number;
  readonly span: number;
  readonly min: number;
  readonly max: number;
  readonly style: CSSProperties;
  readonly onPreview: (ratio: number) => void;
  readonly onCommit: (ratio: number) => void;
};

const step = 0.05;

const SplitDivider = ({ label, direction, ratio, span, min, max, style, onPreview, onCommit }: SplitDividerProps) => {
  const drag = useRef<{ start: number; size: number; from: number; current: number } | null>(null);
  const across = direction === "right";
  const clamp = (value: number) => Math.min(max, Math.max(min, value));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const parent = event.currentTarget.parentElement;
    if (event.button !== 0 || !parent) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const size = (across ? parent.clientWidth : parent.clientHeight) * span;
    drag.current = { start: across ? event.clientX : event.clientY, size, from: ratio, current: ratio };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.size <= 0) return;
    const moved = (across ? event.clientX : event.clientY) - active.start;
    active.current = clamp(active.from + moved / active.size);
    onPreview(active.current);
  };

  const finish = () => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    onCommit(active.current);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const back = across ? "ArrowLeft" : "ArrowUp";
    const forward = across ? "ArrowRight" : "ArrowDown";
    if (event.key === back || event.key === forward) {
      event.preventDefault();
      onCommit(clamp(ratio + (event.key === back ? -step : step)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      onCommit(0.5);
    }
  };

  return (
    <div
      role="separator"
      aria-orientation={across ? "vertical" : "horizontal"}
      aria-label={label}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={Math.round(min * 100)}
      aria-valuemax={Math.round(max * 100)}
      tabIndex={0}
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={() => onCommit(0.5)}
      onKeyDown={onKeyDown}
      className={cn(
        "absolute z-10 touch-none outline-none select-none",
        across ? "w-2 -translate-x-1/2 cursor-col-resize" : "h-2 -translate-y-1/2 cursor-row-resize",
        "after:absolute after:bg-transparent after:transition-[background-color] after:delay-150 after:duration-150 hover:after:bg-input focus-visible:after:bg-ring active:after:bg-ring active:after:delay-0",
        across
          ? "after:inset-y-1 after:left-1/2 after:w-px after:-translate-x-1/2"
          : "after:inset-x-1 after:top-1/2 after:h-px after:-translate-y-1/2",
      )}
    />
  );
};

export { SplitDivider };
