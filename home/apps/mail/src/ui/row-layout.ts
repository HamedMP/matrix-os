/**
 * Row geometry for the virtualised conversation list. Desktop rows share one
 * height (Figma M.1, 77px). Phone rows (Figma M10.4) are 85px, or 111px when
 * the row carries the "Draft by The rabbit · review" pill.
 */
import type { ThreadKey } from "../model";

export const ROW_HEIGHT = 77;
export const COMPACT_ROW_HEIGHT = 85;
export const COMPACT_REVIEW_ROW_HEIGHT = 111;

export interface RowLayout {
  /** `offsets[i]` is the top of row i; `offsets[length]` is the total height. */
  offsets: readonly number[];
  heightAt(index: number): number;
  /** First row whose bottom is below `top`. */
  indexAt(top: number): number;
}

export function rowLayout(keys: readonly ThreadKey[], compact: boolean, review: ReadonlySet<ThreadKey>): RowLayout {
  const offsets = new Array<number>(keys.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < keys.length; i += 1) {
    const height = !compact ? ROW_HEIGHT : review.has(keys[i]) ? COMPACT_REVIEW_ROW_HEIGHT : COMPACT_ROW_HEIGHT;
    offsets[i + 1] = offsets[i] + height;
  }
  return {
    offsets,
    heightAt: (index) => offsets[index + 1] - offsets[index],
    indexAt(top) {
      let low = 0;
      let high = keys.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (offsets[mid + 1] <= top) low = mid + 1;
        else high = mid;
      }
      return low;
    },
  };
}
