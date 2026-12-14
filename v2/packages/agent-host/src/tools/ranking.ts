export type Ranked<T> = { item: T; score: number; tieBreaker: string };

export function scoreSubsequenceMatch(value: string, query: string): number | null {
  if (!query) return 0;
  let queryIndex = 0;
  let firstMatch = -1;
  let previousMatch = -1;
  let gapPenalty = 0;
  for (let valueIndex = 0; valueIndex < value.length; valueIndex++) {
    if (value[valueIndex] !== query[queryIndex]) continue;
    if (firstMatch === -1) firstMatch = valueIndex;
    if (previousMatch !== -1) gapPenalty += valueIndex - previousMatch - 1;
    previousMatch = valueIndex;
    queryIndex++;
    if (queryIndex === query.length) {
      const spanPenalty = previousMatch - firstMatch + 1 - query.length;
      return firstMatch * 2 + gapPenalty * 3 + spanPenalty + Math.min(64, value.length - query.length);
    }
  }
  return null;
}

function boundaryIndex(value: string, query: string, markers: readonly string[]) {
  let best: number | null = null;
  for (const marker of markers) {
    const index = value.indexOf(marker + query);
    if (index !== -1 && (best === null || index + marker.length < best)) best = index + marker.length;
  }
  return best;
}

export function scoreQueryMatch(input: {
  value: string;
  query: string;
  exactBase: number;
  prefixBase?: number;
  boundaryBase?: number;
  includesBase?: number;
  fuzzyBase?: number;
  boundaryMarkers?: readonly string[];
}): number | null {
  const { value, query } = input;
  if (!value || !query) return null;
  const penalty = Math.min(64, Math.max(0, value.length - query.length));
  if (value === query) return input.exactBase;
  if (input.prefixBase !== undefined && value.startsWith(query)) return input.prefixBase + penalty;
  if (input.boundaryBase !== undefined) {
    const index = boundaryIndex(value, query, input.boundaryMarkers ?? [" ", "-", "_", "/"]);
    if (index !== null) return input.boundaryBase + index * 2 + penalty;
  }
  if (input.includesBase !== undefined) {
    const index = value.indexOf(query);
    if (index !== -1) return input.includesBase + index * 2 + penalty;
  }
  if (input.fuzzyBase !== undefined) {
    const fuzzy = scoreSubsequenceMatch(value, query);
    if (fuzzy !== null) return input.fuzzyBase + fuzzy;
  }
  return null;
}

const compare = <T>(left: Ranked<T>, right: Ranked<T>) =>
  left.score - right.score || left.tieBreaker.localeCompare(right.tieBreaker);

export function insertRanked<T>(ranked: Ranked<T>[], candidate: Ranked<T>, limit: number) {
  let low = 0;
  let high = ranked.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const current = ranked[middle];
    if (current && compare(candidate, current) < 0) high = middle;
    else low = middle + 1;
  }
  if (ranked.length >= limit && low >= limit) return;
  ranked.splice(low, 0, candidate);
  if (ranked.length > limit) ranked.pop();
}
