export type Grid = { readonly count: number; readonly columns: number };

const clamp = (value: number, count: number) => Math.max(0, Math.min(count - 1, value));

export const moveSelection = (key: string, index: number, grid: Grid): number | undefined => {
  const { count, columns } = grid;
  if (count === 0) return undefined;
  const none = index < 0 || index >= count;
  switch (key) {
    case "ArrowDown":
      return none ? 0 : clamp(index + columns, count);
    case "ArrowUp":
      return none ? count - 1 : clamp(index - columns, count);
    case "ArrowRight":
      if (columns === 1) return undefined;
      return none ? 0 : clamp(index + 1, count);
    case "ArrowLeft":
      if (columns === 1) return undefined;
      return none ? count - 1 : clamp(index - 1, count);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return undefined;
  }
};

export const matchPrefix = (names: readonly string[], query: string, from: number): number => {
  const needle = query.toLocaleLowerCase();
  if (needle === "" || names.length === 0) return -1;
  const start = needle.length === 1 ? from + 1 : Math.max(0, from);
  for (let step = 0; step < names.length; step++) {
    const index = (((start + step) % names.length) + names.length) % names.length;
    if (names[index]?.toLocaleLowerCase().startsWith(needle)) return index;
  }
  return -1;
};

export const isTypeAhead = (event: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
}) => event.key.length === 1 && event.key !== " " && !event.metaKey && !event.ctrlKey && !event.altKey;

export const typeAheadMs = 900;
