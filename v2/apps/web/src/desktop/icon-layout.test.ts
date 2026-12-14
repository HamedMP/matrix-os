import { defaultDesktopPreferences } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { gridFor, movedCells, placeItems, tidiedCells, type DesktopItem } from "./icon-layout";

const grid = gridFor({ width: 288, height: 284 }, "medium", 3);
const records: DesktopItem[] = [
  { id: "folder:one", kind: "folder", name: "Latest", addedAt: 20 },
  { id: "folder:two", kind: "folder", name: "Oldest", addedAt: 10 },
  { id: "folder:three", kind: "folder", name: "First", addedAt: 15 },
];

it("keeps a pinned slot when the viewport gets smaller and repacks out-of-bounds slots", () => {
  const desktop = {
    ...defaultDesktopPreferences,
    icons: [
      { id: "folder:one", cell: { column: 8, row: 3 } },
      { id: "folder:two", cell: { column: 2, row: 1 } },
    ],
  };
  const actual = placeItems(records, desktop, grid).map(({ id, cell }) => [id, cell.column, cell.row]);
  expect(actual).toEqual([
    ["folder:one", 2, 0],
    ["folder:two", 2, 1],
    ["folder:three", 0, 0],
  ]);
});

it("snaps a multiple-icon drop into distinct cells while leaving other icons in place", () => {
  const placed = placeItems(records, defaultDesktopPreferences, grid);
  const moved = movedCells(placed, ["folder:one", "folder:two"], { x: 87, y: 1 }, grid);
  expect(moved).toEqual([
    { id: "folder:one", cell: { column: 0, row: 0 } },
    { id: "folder:two", cell: { column: 1, row: 1 } },
  ]);
});

it("packs sorted names and dates into the desktop's column order", () => {
  const placed = placeItems(records, defaultDesktopPreferences, grid);
  expect(tidiedCells(placed, grid, "name").map(({ id }) => id)).toEqual(["folder:three", "folder:one", "folder:two"]);
  expect(tidiedCells(placed, grid, "dateAdded").map(({ id }) => id)).toEqual([
    "folder:one",
    "folder:three",
    "folder:two",
  ]);
});
