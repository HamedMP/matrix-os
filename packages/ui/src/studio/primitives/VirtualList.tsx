import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEventHandler, type KeyboardEventHandler, type ReactNode, type Ref } from "react";

export interface VirtualListProps {
  count: number;
  /** Fixed row height in px (Studio rows are 28). */
  rowHeight: number;
  /** Per-row heights for lists with measured single- and multi-line items. */
  rowHeights?: readonly number[];
  renderRow: (index: number, style: CSSProperties) => ReactNode;
  overscan?: number;
  /** Used before layout (jsdom, first frame): how tall the viewport is assumed to be. */
  initialHeight?: number;
  label?: string;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  onFocusCapture?: FocusEventHandler<HTMLDivElement>;
  /** Scroll this row into view when it changes. */
  scrollToIndex?: number | null;
  /** When supplied, reveal only on an explicit navigation request. */
  scrollRequest?: number;
  /**
   * The row that holds keyboard focus (tabIndex 0). When it scrolls out of the window and unmounts, the
   * list itself becomes the Tab stop and scrolls the row back on focus, so Tab never skips the tree.
   */
  focusIndex?: number | null;
  /** Keep the active row mounted while its rank moves outside the viewport. */
  retainFocusedRow?: boolean;
  /** The list itself is always a Tab stop, for read-only lists the keyboard should still scroll (Team roster). */
  focusable?: boolean;
  role?: string;
  className?: string;
  listRef?: Ref<HTMLDivElement>;
}

function rowAtOffset(offsets: readonly number[], offset: number): number {
  let first = 0;
  let last = offsets.length - 1;
  while (first < last) {
    const mid = Math.floor((first + last) / 2);
    if (offset >= offsets[mid + 1]!) first = mid + 1;
    else last = mid;
  }
  return first;
}

/**
 * Windowed list: renders only the rows in view plus overscan, so a 10,000-row sidebar keeps
 * ≤ 60 rows in the DOM and scrolls at 60 fps (quality bar §2).
 */
export function VirtualList({ count, rowHeight, rowHeights, renderRow, overscan = 8, initialHeight = 600, label, onKeyDown, onFocusCapture, scrollToIndex, scrollRequest, focusIndex, retainFocusedRow, focusable = false, role = "tree", className, listRef }: VirtualListProps) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const lastScrollRequest = useRef(scrollRequest);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(initialHeight);
  const [ownsFocus, setOwnsFocus] = useState(false);
  const offsets = useMemo(() => {
    if (!rowHeights) return null;
    const values = [0];
    for (let index = 0; index < count; index += 1) values.push(values[index]! + (rowHeights[index] ?? rowHeight));
    return values;
  }, [count, rowHeight, rowHeights]);

  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight || initialHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [initialHeight]);

  useEffect(() => {
    if (scrollRequest !== undefined && lastScrollRequest.current === scrollRequest) return;
    lastScrollRequest.current = scrollRequest;
    const el = scroller.current;
    if (!el || scrollToIndex == null || scrollToIndex < 0) return;
    const top = offsets?.[scrollToIndex] ?? scrollToIndex * rowHeight;
    const bottom = offsets?.[scrollToIndex + 1] ?? top + rowHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  }, [scrollToIndex, scrollRequest, rowHeight, offsets]);

  const setRefs = useCallback((node: HTMLDivElement | null) => {
    scroller.current = node;
    if (typeof listRef === "function") listRef(node);
    else if (listRef && typeof listRef === "object") (listRef as { current: HTMLDivElement | null }).current = node;
  }, [listRef]);

  const first = Math.max(0, (offsets ? rowAtOffset(offsets, scrollTop) : Math.floor(scrollTop / rowHeight)) - overscan);
  const last = Math.min(count, (offsets ? rowAtOffset(offsets, scrollTop + height) + 1 : Math.ceil((scrollTop + height) / rowHeight)) + overscan);
  const offscreenFocus = focusIndex != null && focusIndex >= 0 && focusIndex < count && (focusIndex < first || focusIndex >= last) ? focusIndex : null;
  const retained = retainFocusedRow && ownsFocus ? offscreenFocus : null;
  const renderAt = (index: number) => renderRow(index, {
    position: "absolute", top: offsets?.[index] ?? index * rowHeight, left: 0, right: 0, height: rowHeights?.[index] ?? rowHeight,
  });
  const rows: ReactNode[] = [];
  if (retained !== null && retained < first) rows.push(renderAt(retained));
  for (let index = first; index < last; index += 1) rows.push(renderAt(index));
  if (retained !== null && retained >= last) rows.push(renderAt(retained));
  const focusRowUnmounted = offscreenFocus !== null && retained === null;
  return (
    <div
      ref={setRefs}
      className={className ? `st-vlist ${className}` : "st-vlist"}
      role={role}
      aria-label={label}
      tabIndex={focusable || focusRowUnmounted ? 0 : -1}
      onFocus={(event) => {
        if (retainFocusedRow && event.currentTarget.contains(event.target)) setOwnsFocus(true);
        if (!focusRowUnmounted || event.target !== event.currentTarget || focusIndex == null) return;
        event.currentTarget.scrollTop = Math.max(0, offsets?.[focusIndex] ?? focusIndex * rowHeight - rowHeight);
        setScrollTop(event.currentTarget.scrollTop);
      }}
      onBlur={retainFocusedRow ? (event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOwnsFocus(false);
      } : undefined}
      onFocusCapture={onFocusCapture}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
    >
      <div className="st-vlist-inner" style={{ height: offsets?.[count] ?? count * rowHeight }}>{rows}</div>
    </div>
  );
}
