import type { FileEntry } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { matchPrefix, moveSelection } from "./selection";
import { filterEntries, nextSort, sortEntries } from "./sort";

const entry = (name: string, kind: FileEntry["kind"], size: number, day: number): FileEntry => ({
  path: `~/${name}`,
  name,
  kind,
  size,
  modifiedAt: new Date(Date.UTC(2026, 11, day)).toISOString(),
});

const entries = [
  entry("notes10.md", "file", 300, 3),
  entry("src", "folder", 0, 1),
  entry("Notes2.md", "file", 100, 9),
  entry("assets", "folder", 0, 5),
  entry("photo.png", "file", 900, 2),
];
const kindOf = (item: FileEntry) => (item.kind === "folder" ? "Folder" : (item.name.split(".").at(-1) ?? ""));
const names = (items: readonly FileEntry[]) => items.map((item) => item.name);

it("keeps folders first and sorts names naturally, ignoring case", () => {
  expect(names(sortEntries(entries, { key: "name", direction: "ascending" }, kindOf))).toEqual([
    "assets",
    "src",
    "Notes2.md",
    "notes10.md",
    "photo.png",
  ]);
  expect(names(sortEntries(entries, { key: "name", direction: "descending" }, kindOf))).toEqual([
    "src",
    "assets",
    "photo.png",
    "notes10.md",
    "Notes2.md",
  ]);
});

it("sorts by size, date and kind with name as the tie-break", () => {
  expect(names(sortEntries(entries, { key: "size", direction: "descending" }, kindOf))).toEqual([
    "assets",
    "src",
    "photo.png",
    "notes10.md",
    "Notes2.md",
  ]);
  expect(names(sortEntries(entries, { key: "modified", direction: "descending" }, kindOf)).slice(2)).toEqual([
    "Notes2.md",
    "notes10.md",
    "photo.png",
  ]);
  expect(names(sortEntries(entries, { key: "kind", direction: "ascending" }, kindOf)).slice(2)).toEqual([
    "Notes2.md",
    "notes10.md",
    "photo.png",
  ]);
});

it("toggles direction on the same column and uses each column's natural first direction", () => {
  expect(nextSort({ key: "name", direction: "ascending" }, "name")).toEqual({ key: "name", direction: "descending" });
  expect(nextSort({ key: "name", direction: "ascending" }, "modified")).toEqual({
    key: "modified",
    direction: "descending",
  });
  expect(nextSort({ key: "size", direction: "descending" }, "kind")).toEqual({ key: "kind", direction: "ascending" });
});

it("filters by a case-insensitive name match", () => {
  expect(names(filterEntries(entries, " NOTES "))).toEqual(["notes10.md", "Notes2.md"]);
  expect(filterEntries(entries, "")).toBe(entries);
});

it("moves selection in lists and grids without leaving the bounds", () => {
  expect(moveSelection("ArrowDown", -1, { count: 5, columns: 1 })).toBe(0);
  expect(moveSelection("ArrowUp", -1, { count: 5, columns: 1 })).toBe(4);
  expect(moveSelection("ArrowDown", 4, { count: 5, columns: 1 })).toBe(4);
  expect(moveSelection("ArrowUp", 0, { count: 5, columns: 1 })).toBe(0);
  expect(moveSelection("ArrowRight", 1, { count: 5, columns: 1 })).toBeUndefined();
  expect(moveSelection("ArrowDown", 1, { count: 5, columns: 3 })).toBe(4);
  expect(moveSelection("ArrowDown", 2, { count: 5, columns: 3 })).toBe(4);
  expect(moveSelection("ArrowUp", 4, { count: 5, columns: 3 })).toBe(1);
  expect(moveSelection("ArrowRight", 4, { count: 5, columns: 3 })).toBe(4);
  expect(moveSelection("ArrowLeft", 0, { count: 5, columns: 3 })).toBe(0);
  expect(moveSelection("End", 0, { count: 5, columns: 3 })).toBe(4);
  expect(moveSelection("ArrowDown", 0, { count: 0, columns: 1 })).toBeUndefined();
});

it("type-to-select finds the next prefix match and cycles on a repeated letter", () => {
  const list = ["alpha", "beta", "bravo", "charlie"];
  expect(matchPrefix(list, "b", -1)).toBe(1);
  expect(matchPrefix(list, "b", 1)).toBe(2);
  expect(matchPrefix(list, "b", 2)).toBe(1);
  expect(matchPrefix(list, "br", 1)).toBe(2);
  expect(matchPrefix(list, "CH", 0)).toBe(3);
  expect(matchPrefix(list, "z", 0)).toBe(-1);
});
