import { expect, it } from "vite-plus/test";

import { shortcutGroups, type Shortcut } from "./catalog";
import { assignModifier, defaultBindings, type Bindings } from "./modifiers";

const modifierOrder = ["⌘", "⌃", "⌥", "⇧"];

const combos = (shortcut: Shortcut) => {
  const modifiers = shortcut.keys
    .flatMap((key) => [...key])
    .filter((key) => modifierOrder.includes(key))
    .toSorted((a, b) => modifierOrder.indexOf(a) - modifierOrder.indexOf(b))
    .join("");
  const rest = shortcut.keys.filter((key) => ![...key].every((char) => modifierOrder.includes(char)));
  const last = rest.at(-1) ?? "";
  const keys = last === "1–9" ? ["1", "2", "3", "4", "5", "6", "7", "8", "9"] : last.split(" ").filter(Boolean);
  return keys.map((key) => `${modifiers}${key.toUpperCase()}`);
};

const clashes = (bindings: Bindings, macDesktop: boolean) => {
  const shortcuts = shortcutGroups(bindings, macDesktop).flatMap((group) => group.shortcuts);
  const seen = new Map<string, Shortcut>();
  const found: string[] = [];
  for (const shortcut of shortcuts) {
    for (const combo of combos(shortcut)) {
      const key = `${shortcut.scope ?? "everywhere"} ${combo}`;
      const other = seen.get(key);
      if (other) found.push(`${combo}: ${other.id} and ${shortcut.id}`);
      seen.set(key, shortcut);
      const global = seen.get(`everywhere ${combo}`);
      if (shortcut.scope && global && shortcut.shadows !== global.id)
        found.push(`${combo}: ${shortcut.id} hides ${global.id} without saying so`);
    }
  }
  return found;
};

it("has no two shortcuts on the same keys", () => {
  expect(clashes(defaultBindings, false)).toEqual([]);
  expect(clashes(defaultBindings, true)).toEqual([]);
});

it("stays clash-free for every modifier a person can pick for place tabs", () => {
  for (const modifier of ["⌘", "⌥", "⌃", "⌘⌃", "⌘⌥"] as const) {
    const { bindings } = assignModifier(defaultBindings, "place", modifier);
    expect(clashes(bindings, true)).toEqual([]);
  }
});
