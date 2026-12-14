type Bases = {
  readonly exact: number;
  readonly prefix?: number;
  readonly boundary?: number;
  readonly includes?: number;
  readonly fuzzy?: number;
};

const subsequence = (value: string, query: string): number | null => {
  let at = 0;
  let first = -1;
  let previous = -1;
  let gaps = 0;
  for (let index = 0; index < value.length && at < query.length; index++) {
    if (value[index] !== query[at]) continue;
    if (first === -1) first = index;
    if (previous !== -1) gaps += index - previous - 1;
    previous = index;
    at++;
  }
  if (at < query.length) return null;
  return first * 2 + gaps * 3 + (previous - first + 1 - query.length) + Math.min(64, value.length - query.length);
};

const boundaryIndex = (value: string, query: string) => {
  let best: number | null = null;
  for (const marker of [" ", "-", "_", "/", ":"]) {
    const index = value.indexOf(marker + query);
    if (index !== -1 && (best === null || index + 1 < best)) best = index + 1;
  }
  return best;
};

export const scoreMatch = (value: string, query: string, bases: Bases): number | null => {
  if (!value || !query) return null;
  const penalty = Math.min(64, Math.max(0, value.length - query.length));
  if (value === query) return bases.exact;
  if (bases.prefix !== undefined && value.startsWith(query)) return bases.prefix + penalty;
  const boundary = bases.boundary === undefined ? null : boundaryIndex(value, query);
  if (bases.boundary !== undefined && boundary !== null) return bases.boundary + boundary * 2 + penalty;
  const includes = value.indexOf(query);
  if (bases.includes !== undefined && includes !== -1) return bases.includes + includes * 2 + penalty;
  const fuzzy = bases.fuzzy === undefined ? null : subsequence(value, query);
  return fuzzy === null || bases.fuzzy === undefined ? null : bases.fuzzy + fuzzy;
};

export const rank = <T>(items: readonly T[], query: string, score: (item: T, query: string) => number | null) => {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  return items
    .flatMap((item) => {
      const value = score(item, needle);
      return value === null ? [] : [{ item, value }];
    })
    .toSorted((a, b) => a.value - b.value)
    .map((entry) => entry.item);
};

export const scoreNamed = (name: string, description: string, query: string) => {
  const scores = [
    scoreMatch(name.toLowerCase(), query, { exact: 0, prefix: 2, boundary: 4, includes: 6, fuzzy: 100 }),
    scoreMatch(description.toLowerCase(), query, { exact: 20, prefix: 22, boundary: 24, includes: 26 }),
  ].filter((value): value is number => value !== null);
  return scores.length === 0 ? null : Math.min(...scores);
};
