import type { FileEntry } from "@mos/contracts";

import { sortEntries, type Sort } from "./sort";

export type GroupKey = "none" | "kind" | "date";
export type EntryGroup = { readonly id: string; readonly label: string; readonly entries: readonly FileEntry[] };

const dayMs = 24 * 60 * 60 * 1000;
const dateBuckets = ["Today", "Yesterday", "This week", "Earlier"] as const;

const startOfDay = (time: Date) => new Date(time.getFullYear(), time.getMonth(), time.getDate()).getTime();

export const dateBucket = (iso: string, now: Date): (typeof dateBuckets)[number] => {
  const today = startOfDay(now);
  const time = Date.parse(iso);
  if (time >= today) return "Today";
  if (time >= today - dayMs) return "Yesterday";
  if (time >= today - 7 * dayMs) return "This week";
  return "Earlier";
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const kindOrder = (labels: readonly string[], folderLabel: string) =>
  labels.toSorted((a, b) => (a === folderLabel ? -1 : b === folderLabel ? 1 : collator.compare(a, b)));

export const groupEntries = (
  entries: readonly FileEntry[],
  sort: Sort,
  group: GroupKey,
  kindOf: (entry: FileEntry) => string,
  now = new Date(),
): readonly EntryGroup[] => {
  const sorted = sortEntries(entries, sort, kindOf);
  if (group === "none") return [{ id: "all", label: "", entries: sorted }];
  const keyOf = group === "kind" ? kindOf : (entry: FileEntry) => dateBucket(entry.modifiedAt, now);
  const buckets = new Map<string, FileEntry[]>();
  for (const entry of sorted) {
    const key = keyOf(entry);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(entry);
    else buckets.set(key, [entry]);
  }
  const present = [...buckets.keys()];
  const ordered =
    group === "kind" ? kindOrder(present, "Folder") : dateBuckets.filter((bucket) => buckets.has(bucket)).map(String);
  const directed =
    group === "date" && sort.key === "modified" && sort.direction === "ascending" ? ordered.toReversed() : ordered;
  return directed.map((key) => ({ id: key, label: key, entries: buckets.get(key) ?? [] }));
};

export const flatten = (groups: readonly EntryGroup[]): readonly FileEntry[] => groups.flatMap((item) => item.entries);
