import type { FileEntry } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { dateBucket, flatten, groupEntries } from "./group";

const now = new Date(2026, 11, 14, 15, 0);
const at = (daysAgo: number, hour = 10) => new Date(2026, 11, 14 - daysAgo, hour).toISOString();

const entry = (name: string, kind: FileEntry["kind"], modifiedAt: string): FileEntry => ({
  path: `~/${name}`,
  name,
  kind,
  size: 1,
  modifiedAt,
});

const entries = [
  entry("old.pdf", "file", at(30)),
  entry("today.md", "file", at(0)),
  entry("docs", "folder", at(3)),
  entry("yesterday.png", "file", at(1, 23)),
  entry("early.md", "file", at(0, 0)),
];
const kindOf = (item: FileEntry) => (item.kind === "folder" ? "Folder" : (item.name.split(".").at(-1) ?? ""));
const shape = (groups: ReturnType<typeof groupEntries>) =>
  groups.map((group) => [group.label, group.entries.map((item) => item.name)]);

it("puts times into Today, Yesterday, This week and Earlier by calendar day", () => {
  expect(dateBucket(at(0, 0), now)).toBe("Today");
  expect(dateBucket(at(1, 23), now)).toBe("Yesterday");
  expect(dateBucket(at(6), now)).toBe("This week");
  expect(dateBucket(at(8), now)).toBe("Earlier");
});

it("groups by date newest first, sorted inside each group, folders first", () => {
  const groups = groupEntries(entries, { key: "name", direction: "ascending" }, "date", kindOf, now);
  expect(shape(groups)).toEqual([
    ["Today", ["early.md", "today.md"]],
    ["Yesterday", ["yesterday.png"]],
    ["This week", ["docs"]],
    ["Earlier", ["old.pdf"]],
  ]);
});

it("lists the oldest group first when sorting by date ascending", () => {
  const groups = groupEntries(entries, { key: "modified", direction: "ascending" }, "date", kindOf, now);
  expect(groups.map((group) => group.label)).toEqual(["Earlier", "This week", "Yesterday", "Today"]);
});

it("groups by kind with folders first, then kinds alphabetically", () => {
  const groups = groupEntries(entries, { key: "name", direction: "ascending" }, "kind", kindOf, now);
  expect(groups.map((group) => group.label)).toEqual(["Folder", "md", "pdf", "png"]);
});

it("is one unlabeled group when grouping is off", () => {
  const groups = groupEntries(entries, { key: "name", direction: "ascending" }, "none", kindOf, now);
  expect(shape(groups)).toEqual([["", ["docs", "early.md", "old.pdf", "today.md", "yesterday.png"]]]);
  expect(flatten(groups)).toHaveLength(entries.length);
});
