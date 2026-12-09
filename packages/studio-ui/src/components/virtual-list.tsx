import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { cx } from "../lib/cx";
import { rowOffsets, visibleRange, type VirtualRange } from "../lib/virtual";

/** Lists at or under this size render every row: windowing only pays off past it. */
export const VIRTUAL_THRESHOLD = 80;

/**
 * Windowing for a scroll container you already have (the sidebar tree): give it the scroller,
 * the row count and the row height (a number, or per index for mixed headers and rows).
 * Re-renders only when the visible window changes, at most once per frame.
 */
export function useVirtualRows({ scrollRef, count, rowHeight, overscan = 8, enabled = count > VIRTUAL_THRESHOLD }: {
  scrollRef: RefObject<HTMLElement | null>;
  count: number;
  rowHeight: number | ((index: number) => number);
  overscan?: number;
  enabled?: boolean;
}): VirtualRange {
  const offsets = useMemo(() => rowOffsets(count, rowHeight), [count, rowHeight]);
  const [view, setView] = useState({ top: 0, height: 900 });
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !enabled) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      setView((current) => (current.top === element.scrollTop && current.height === element.clientHeight ? current : { top: element.scrollTop, height: element.clientHeight }));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    element.addEventListener("scroll", schedule, { passive: true });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    resize?.observe(element);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      element.removeEventListener("scroll", schedule);
      resize?.disconnect();
    };
  }, [scrollRef, enabled]);
  const total = offsets[count] ?? 0;
  const all = useMemo<VirtualRange>(() => ({ start: 0, end: count, padTop: 0, padBottom: 0, total }), [count, total]);
  const windowed = useMemo(() => visibleRange(offsets, view.top, view.height, overscan), [offsets, view.top, view.height, overscan]);
  return enabled ? windowed : all;
}

/**
 * A scrolling list that renders only the rows in view (plus `overscan`). Fixed or per-index
 * row heights; under 80 items it renders everything, so short lists stay plain DOM.
 */
export function VirtualList<T>({ items, rowHeight, renderRow, getKey, overscan, className, label, role = "list" }: {
  items: readonly T[];
  rowHeight: number | ((index: number) => number);
  renderRow(item: T, index: number): ReactNode;
  getKey(item: T, index: number): string;
  overscan?: number;
  className?: string;
  label?: string;
  role?: "list" | "listbox" | "tree" | "grid";
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const range = useVirtualRows({ scrollRef: scroller, count: items.length, rowHeight, ...(overscan === undefined ? {} : { overscan }) });
  const rows: ReactNode[] = [];
  for (let index = range.start; index < range.end; index += 1) {
    const item = items[index]!;
    rows.push(<div key={getKey(item, index)} style={{ height: typeof rowHeight === "number" ? rowHeight : rowHeight(index) }}>{renderRow(item, index)}</div>);
  }
  return (
    <div ref={scroller} role={role} aria-label={label} className={cx("min-h-0 overflow-y-auto [overflow-anchor:none]", className)}>
      {range.padTop ? <div aria-hidden style={{ height: range.padTop }} /> : null}
      {rows}
      {range.padBottom ? <div aria-hidden style={{ height: range.padBottom }} /> : null}
    </div>
  );
}
