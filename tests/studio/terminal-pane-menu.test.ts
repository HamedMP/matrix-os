// Figma 19.5 pane menu (`3113:60105`): Split right ⌘D, Split down ⌘⇧D, Rename pane, Clear scrollback ⌘K,
// Close pane ⌘W, one group, icons on every item. Faults detected: wrong order, missing keys, actions crossed.
import { describe, expect, it, vi } from "vitest";
import { terminalPaneMenuSections, webTerminalPaneMenuKeys } from "../../packages/ui/src/studio/shell/terminal-pane-menu";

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

  // Fault (QA :3890, Web off macOS): the menu said Ctrl+D / Ctrl+Shift+D / Ctrl+K / Ctrl+W, but on Web Ctrl+D is the
  // shell's EOF, split down is Ctrl+Alt+Shift+D, and nothing on Web clears or closes a pane by key.
  it("names the keys that work on Web: the Herdr bindings, no key where Web has none", () => {
    const actions = { splitRight: vi.fn(), splitDown: vi.fn(), clearScrollback: vi.fn(), close: vi.fn() };
    const shortcuts = (mac: boolean) => terminalPaneMenuSections(actions, webTerminalPaneMenuKeys(mac))[0]!.items.map((item) => item.shortcut ?? null);
    expect(shortcuts(false)).toEqual(["Ctrl+Shift+D", "Ctrl+Alt+Shift+D", null, null]);
    expect(shortcuts(true)).toEqual(["Meta+D", "Shift+Meta+D", null, null]);
  });
});
