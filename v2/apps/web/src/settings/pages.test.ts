import { expect, it } from "vite-plus/test";

import { searchSettings } from "./pages";

it("finds nothing for an empty query", () => {
  expect(searchSettings("   ")).toEqual([]);
});

it("finds rows by label or keyword and names their page", () => {
  expect(searchSettings("dark")).toContainEqual({
    target: "appearance",
    entryId: "color-scheme",
    label: "Color scheme",
    page: "Appearance",
  });
  expect(searchSettings("agents.md").map((result) => result.entryId)).toEqual(["guide"]);
});

it("returns the page itself when the query names it", () => {
  expect(searchSettings("keyboard")).toEqual([
    { target: "keyboard", entryId: null, label: "Keyboard shortcuts", page: "Keyboard shortcuts" },
  ]);
});

it("needs every word to match", () => {
  expect(searchSettings("compact rows").map((result) => result.entryId)).toEqual(["density"]);
  expect(searchSettings("compact purple")).toEqual([]);
});
