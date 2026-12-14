import { expect, it } from "vite-plus/test";

import { filterShortcuts, shortcutGroups } from "./catalog";
import { assignModifier, defaultBindings } from "./modifiers";

it("assigns a free modifier without touching the other group", () => {
  expect(assignModifier(defaultBindings, "place", "⌥")).toEqual({
    bindings: { place: "⌥", computer: "⌘⌃" },
    swapped: null,
  });
});

it("swaps the two groups when the new modifier is already taken", () => {
  expect(assignModifier(defaultBindings, "place", "⌘⌃")).toEqual({
    bindings: { place: "⌘⌃", computer: "⌘" },
    swapped: "computer",
  });
  expect(assignModifier(defaultBindings, "computer", "⌘")).toEqual({
    bindings: { place: "⌘⌃", computer: "⌘" },
    swapped: "place",
  });
});

it("never leaves both groups on one modifier", () => {
  for (const group of ["place", "computer"] as const) {
    for (const modifier of ["⌘", "⌥", "⌃", "⌘⌃", "⌘⌥"] as const) {
      const { bindings } = assignModifier(defaultBindings, group, modifier);
      expect(bindings.place).not.toBe(bindings.computer);
    }
  }
});

it("shows each group's current modifier in its shortcut keys", () => {
  const groups = shortcutGroups({ place: "⌥", computer: "⌘⌥" });
  expect(groups.find((group) => group.id === "place")?.shortcuts[0]?.keys).toEqual(["⌥", "1–9"]);
  expect(groups.find((group) => group.id === "computer")?.shortcuts[0]?.keys).toEqual(["⌘", "⌥", "1–9"]);
});

it("filters shortcuts by label and keeps whole groups that match by title", () => {
  const groups = shortcutGroups(defaultBindings);
  expect(filterShortcuts(groups, "  ")).toBe(groups);
  const sidebar = filterShortcuts(groups, "SIDEBAR");
  expect(sidebar.map((group) => group.id)).toEqual(["window"]);
  expect(sidebar[0]?.shortcuts.map((shortcut) => shortcut.id)).toEqual(["sidebar"]);
  expect(filterShortcuts(groups, "navigation")[0]?.shortcuts).toHaveLength(7);
  expect(filterShortcuts(groups, "nothing like this")).toEqual([]);
});
