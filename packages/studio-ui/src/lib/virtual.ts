/**
 * Windowing math for long lists (156+ terminals in the sidebar, Activity, file lists).
 * Pure, so it is unit-tested; `VirtualList` and `useVirtualRows` draw with it.
 */
export interface VirtualRange {
  /** First rendered index (inclusive). */
  start: number;
  /** Last rendered index (exclusive). */
  end: number;
  /** Space above the first rendered row. */
  padTop: number;
  /** Space below the last rendered row. */
  padBottom: number;
  total: number;
}

/** Offsets: offsets[i] = top of row i; offsets[count] = total height. */
export function rowOffsets(count: number, height: number | ((index: number) => number)): Float64Array {
  const offsets = new Float64Array(count + 1);
  for (let index = 0; index < count; index += 1) offsets[index + 1] = offsets[index]! + (typeof height === "number" ? height : height(index));
  return offsets;
}

/** Index of the row containing `y` (binary search over offsets). */
function rowAt(offsets: Float64Array, y: number): number {
  let low = 0;
  let high = offsets.length - 2;
  if (high < 0) return 0;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (offsets[mid]! <= y) low = mid;
    else high = mid - 1;
  }
  return low;
}

export function visibleRange(offsets: Float64Array, scrollTop: number, viewport: number, overscan: number): VirtualRange {
  const count = offsets.length - 1;
  const total = offsets[count] ?? 0;
  if (count <= 0) return { start: 0, end: 0, padTop: 0, padBottom: 0, total: 0 };
  const top = Math.max(0, Math.min(scrollTop, Math.max(0, total - viewport)));
  const start = Math.max(0, rowAt(offsets, top) - overscan);
  const end = Math.min(count, rowAt(offsets, top + Math.max(viewport, 0)) + 1 + overscan);
  return { start, end, padTop: offsets[start]!, padBottom: total - offsets[end]!, total };
}
