import type { FileEntry } from "@mos/contracts";

export type SortKey = "name" | "kind" | "size" | "modified";
export type SortDirection = "ascending" | "descending";
export type Sort = { readonly key: SortKey; readonly direction: SortDirection };

export const defaultSort: Sort = { key: "name", direction: "ascending" };

const firstDirection: Readonly<Record<SortKey, SortDirection>> = {
  name: "ascending",
  kind: "ascending",
  size: "descending",
  modified: "descending",
};

export const nextSort = (current: Sort, key: SortKey): Sort =>
  current.key === key
    ? { key, direction: current.direction === "ascending" ? "descending" : "ascending" }
    : { key, direction: firstDirection[key] };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const byName = (a: FileEntry, b: FileEntry) => collator.compare(a.name, b.name);

const compareBy = (key: SortKey, kindOf: (entry: FileEntry) => string) => {
  switch (key) {
    case "name":
      return byName;
    case "kind":
      return (a: FileEntry, b: FileEntry) => collator.compare(kindOf(a), kindOf(b));
    case "size":
      return (a: FileEntry, b: FileEntry) => a.size - b.size;
    case "modified":
      return (a: FileEntry, b: FileEntry) => Date.parse(a.modifiedAt) - Date.parse(b.modifiedAt);
  }
};

export const sortEntries = (
  entries: readonly FileEntry[],
  sort: Sort,
  kindOf: (entry: FileEntry) => string,
): FileEntry[] => {
  const compare = compareBy(sort.key, kindOf);
  const sign = sort.direction === "ascending" ? 1 : -1;
  return entries.toSorted((a, b) => {
    const folders = Number(b.kind === "folder") - Number(a.kind === "folder");
    if (folders !== 0) return folders;
    return sign * compare(a, b) || byName(a, b);
  });
};

export const filterEntries = (entries: readonly FileEntry[], query: string): readonly FileEntry[] => {
  const needle = query.trim().toLocaleLowerCase();
  return needle === "" ? entries : entries.filter((entry) => entry.name.toLocaleLowerCase().includes(needle));
};
