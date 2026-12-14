import { expect, it } from "vite-plus/test";

import { filterShortcuts, shortcutGroups } from "./catalog";
import { assignModifier, bindingGroups, defaultBindings, modifiers } from "./modifiers";

it("assigns a free modifier without touching the other groups", () => {
  expect(assignModifier(defaultBindings, "place", "⌃")).toEqual({
    bindings: { place: "⌃", session: "⌥", computer: "⌘⌃" },
    swapped: null,
  });
});

it("swaps with whichever group already uses the new modifier", () => {
  expect(assignModifier(defaultBindings, "place", "⌘⌃")).toEqual({
    bindings: { place: "⌘⌃", session: "⌥", computer: "⌘" },
    swapped: "computer",
  });
  expect(assignModifier(defaultBindings, "session", "⌘")).toEqual({
    bindings: { place: "⌥", session: "⌘", computer: "⌘⌃" },
    swapped: "place",
  });
});

it("never leaves two groups on one modifier", () => {
  for (const group of bindingGroups) {
    for (const modifier of modifiers) {
      const { bindings } = assignModifier(defaultBindings, group, modifier);
      expect(new Set(Object.values(bindings)).size).toBe(bindingGroups.length);
    }
  }
});

it("shows each group's current modifier in its shortcut keys", () => {
  const groups = shortcutGroups({ place: "⌥", session: "⌃", computer: "⌘⌥" });
  expect(groups.find((group) => group.id === "place")?.shortcuts[0]?.keys).toEqual(["⌥", "1–9"]);
  expect(groups.find((group) => group.id === "computer")?.shortcuts[0]?.keys).toEqual(["⌘", "⌥", "1–9"]);
});

it("filters shortcuts by label and keeps whole groups that match by title", () => {
  const groups = shortcutGroups(defaultBindings);
  expect(filterShortcuts(groups, "  ")).toBe(groups);
  const sidebar = filterShortcuts(groups, "SIDEBAR");
  expect(sidebar.map((group) => group.id)).toEqual(["window"]);
  expect(sidebar[0]?.shortcuts.map((shortcut) => shortcut.id)).toEqual(["sidebar"]);
  expect(filterShortcuts(groups, "navigation")[0]?.shortcuts).toHaveLength(9);
  expect(filterShortcuts(groups, "nothing like this")).toEqual([]);
});
