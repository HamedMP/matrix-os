/** The rows a scroll position shows, plus overscan (F-3: 10k rows render at most ~60). */
export function virtualWindow(input: {
  count: number;
  rowHeight: number;
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
}): { start: number; end: number; offsetTop: number; totalHeight: number } {
  const overscan = input.overscan ?? 8;
  const visible = Math.ceil(Math.max(0, input.viewportHeight) / input.rowHeight);
  const first = Math.max(0, Math.floor(Math.max(0, input.scrollTop) / input.rowHeight) - overscan);
  const end = Math.min(input.count, first + visible + overscan * 2);
  const start = Math.min(first, end);
  return { start, end, offsetTop: start * input.rowHeight, totalHeight: input.count * input.rowHeight };
}
