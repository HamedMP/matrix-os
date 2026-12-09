import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEventHandler, type ReactNode, type Ref } from "react";

export interface VirtualListProps {
  count: number;
  /** Fixed row height in px (Studio rows are 28). */
  rowHeight: number;
  renderRow: (index: number, style: CSSProperties) => ReactNode;
  overscan?: number;
  /** Used before layout (jsdom, first frame): how tall the viewport is assumed to be. */
  initialHeight?: number;
  label?: string;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  /** Scroll this row into view when it changes. */
  scrollToIndex?: number | null;
  /**
   * The row that holds keyboard focus (tabIndex 0). When it scrolls out of the window and unmounts, the
   * list itself becomes the Tab stop and scrolls the row back on focus, so Tab never skips the tree.
   */
  focusIndex?: number | null;
  /** The list itself is always a Tab stop, for read-only lists the keyboard should still scroll (Team roster). */
  focusable?: boolean;
  role?: string;
  className?: string;
  listRef?: Ref<HTMLDivElement>;
}

/**
 * Fixed-height windowed list: renders only the rows in view plus overscan, so a 10,000-row sidebar keeps
 * ≤ 60 rows in the DOM and scrolls at 60 fps (quality bar §2).
 */
export function VirtualList({ count, rowHeight, renderRow, overscan = 8, initialHeight = 600, label, onKeyDown, scrollToIndex, focusIndex, focusable = false, role = "tree", className, listRef }: VirtualListProps) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(initialHeight);

  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight || initialHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [initialHeight]);

  useEffect(() => {
    const el = scroller.current;
    if (!el || scrollToIndex == null || scrollToIndex < 0) return;
    const top = scrollToIndex * rowHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeight - el.clientHeight;
  }, [scrollToIndex, rowHeight]);

  const setRefs = useCallback((node: HTMLDivElement | null) => {
    scroller.current = node;
    if (typeof listRef === "function") listRef(node);
    else if (listRef && typeof listRef === "object") (listRef as { current: HTMLDivElement | null }).current = node;
  }, [listRef]);

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(count, Math.ceil((scrollTop + height) / rowHeight) + overscan);
  const rows: ReactNode[] = [];
  for (let index = first; index < last; index += 1) {
    rows.push(renderRow(index, { position: "absolute", top: index * rowHeight, left: 0, right: 0, height: rowHeight }));
  }
  const focusRowUnmounted = focusIndex != null && count > 0 && (focusIndex < first || focusIndex >= last);
  return (
    <div
      ref={setRefs}
      className={className ? `st-vlist ${className}` : "st-vlist"}
      role={role}
      aria-label={label}
      tabIndex={focusable || focusRowUnmounted ? 0 : -1}
      onFocus={(event) => {
        if (!focusRowUnmounted || event.target !== event.currentTarget || focusIndex == null) return;
        event.currentTarget.scrollTop = Math.max(0, focusIndex * rowHeight - rowHeight);
        setScrollTop(event.currentTarget.scrollTop);
      }}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
    >
      <div className="st-vlist-inner" style={{ height: count * rowHeight }}>{rows}</div>
    </div>
  );
}
