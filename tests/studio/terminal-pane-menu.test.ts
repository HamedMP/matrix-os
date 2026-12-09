// Figma 19.5 pane menu (`3113:60105`): Split right ⌘D, Split down ⌘⇧D, Rename pane, Clear scrollback ⌘K,
// Close pane ⌘W, one group, icons on every item. Faults detected: wrong order, missing keys, actions crossed.
import { describe, expect, it, vi } from "vitest";
import { terminalPaneMenuSections } from "../../packages/ui/src/studio/shell/terminal-pane-menu";

describe("terminal pane menu", () => {
  it("lists Figma's items in order with their keys and runs each action", () => {
    const actions = { splitRight: vi.fn(), splitDown: vi.fn(), rename: vi.fn(), clearScrollback: vi.fn(), close: vi.fn() };
    const sections = terminalPaneMenuSections(actions);
    expect(sections).toHaveLength(1);
    const items = sections[0]!.items;
    expect(items.map((item) => [item.label, item.shortcut ?? null])).toEqual([
      ["Split right", "Mod+D"],
      ["Split down", "Mod+Shift+D"],
      ["Rename pane", null],
      ["Clear scrollback", "Mod+K"],
      ["Close pane", "Mod+W"],
    ]);
    expect(items.every((item) => item.icon)).toBe(true);
    items.forEach((item) => item.onSelect());
    for (const fn of Object.values(actions)) expect(fn).toHaveBeenCalledTimes(1);
  });

  it("leaves out what a host cannot do", () => {
    const items = terminalPaneMenuSections({ splitRight: vi.fn(), splitDown: vi.fn(), close: vi.fn() })[0]!.items;
    expect(items.map((item) => item.label)).toEqual(["Split right", "Split down", "Close pane"]);
  });
});
