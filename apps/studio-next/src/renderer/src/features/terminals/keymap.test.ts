import { describe, expect, it } from "vitest";
import { isAppShortcut } from "./keymap";

const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}, code?: string) => ({
  type: "keydown", key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods, ...(code ? { code } : {}),
});

describe("terminal keymap", () => {
  it("leaves window chords to the app on macOS", () => {
    expect(isAppShortcut(key("d", { metaKey: true }), true)).toBe(true);
    expect(isAppShortcut(key("D", { metaKey: true, shiftKey: true }, "KeyD"), true)).toBe(true);
    expect(isAppShortcut(key("Enter", { metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(isAppShortcut(key("ArrowLeft", { metaKey: true, altKey: true }), true)).toBe(true);
    expect(isAppShortcut(key("F2"), true)).toBe(true);
    expect(isAppShortcut(key("Tab", { ctrlKey: true }), true)).toBe(true);
  });

  it("keeps copy, paste, select all and plain Ctrl keys with the program", () => {
    expect(isAppShortcut(key("c", { metaKey: true }), true)).toBe(false);
    expect(isAppShortcut(key("v", { metaKey: true }), true)).toBe(false);
    expect(isAppShortcut(key("a", { metaKey: true }), true)).toBe(false);
    expect(isAppShortcut(key("c", { ctrlKey: true }), true)).toBe(false);
    expect(isAppShortcut(key("d", { ctrlKey: true }), true)).toBe(false);
    expect(isAppShortcut(key("x"), true)).toBe(false);
    expect(isAppShortcut({ ...key("d", { metaKey: true }), type: "keyup" }, true)).toBe(false);
  });

  it("uses Ctrl+Shift pane keys off macOS so Ctrl+D still reaches the shell", () => {
    expect(isAppShortcut(key("d", { ctrlKey: true }), false)).toBe(false);
    expect(isAppShortcut(key("t", { ctrlKey: true }), false)).toBe(false);
    expect(isAppShortcut(key("w", { ctrlKey: true }), false)).toBe(false);
    expect(isAppShortcut(key("D", { ctrlKey: true, shiftKey: true }, "KeyD"), false)).toBe(true);
    expect(isAppShortcut(key("Tab", { ctrlKey: true }), false)).toBe(true);
  });
});
