import { describe, expect, it } from "vitest";
import { formatKeys, keyTokens, matchesKeys, parseKeys } from "./keys";

const press = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}, code?: string) => ({
  key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods, ...(code ? { code } : {}),
});

describe("keys", () => {
  it("parses modifiers and a literal plus", () => {
    expect(parseKeys("mod+shift+d")).toEqual({ key: "d", mod: true, ctrl: false, shift: true, alt: false });
    expect(parseKeys("mod++").key).toBe("+");
  });

  it("maps mod to ⌘ on macOS and Ctrl elsewhere", () => {
    expect(matchesKeys(press("t", { metaKey: true }), "mod+t", true)).toBe(true);
    expect(matchesKeys(press("t", { ctrlKey: true }), "mod+t", true)).toBe(false);
    expect(matchesKeys(press("t", { ctrlKey: true }), "mod+t", false)).toBe(true);
  });

  it("matches the physical key when shift changes event.key", () => {
    expect(matchesKeys(press("D", { metaKey: true, shiftKey: true }, "KeyD"), "mod+shift+d", true)).toBe(true);
    expect(matchesKeys(press("d", { metaKey: true }, "KeyD"), "mod+shift+d", true)).toBe(false);
  });

  it("keeps ctrl+tab distinct from mod+tab on macOS", () => {
    expect(matchesKeys(press("Tab", { ctrlKey: true }), "ctrl+tab", true)).toBe(true);
    expect(matchesKeys(press("Tab", { metaKey: true }), "ctrl+tab", true)).toBe(false);
  });

  it("treats ctrl and mod as the Ctrl key off macOS", () => {
    expect(matchesKeys(press("Tab", { ctrlKey: true }), "ctrl+tab", false)).toBe(true);
    expect(matchesKeys(press("Tab", { ctrlKey: true, shiftKey: true }), "ctrl+tab", false)).toBe(false);
    expect(matchesKeys(press("t", { metaKey: true }), "mod+t", false)).toBe(false);
  });

  it("formats for each platform in the Figma order (⌘⇧, 3b.9)", () => {
    expect(formatKeys("mod+shift+d", true)).toBe("⌘⇧D");
    expect(formatKeys("mod+shift+d", false)).toBe("Ctrl+Shift+D");
    expect(formatKeys("mod+shift+enter", true)).toBe("⌘⇧↵");
    expect(formatKeys("ctrl+tab", true)).toBe("⌃⇥");
  });

  it("splits a chord into one chip per key for the shortcut sheet (3b.12)", () => {
    expect(keyTokens("mod+shift+c", true)).toEqual(["⌘", "⇧", "C"]);
    expect(keyTokens("mod+,", true)).toEqual(["⌘", ","]);
    expect(keyTokens("mod+alt+arrowleft", false)).toEqual(["Ctrl", "Alt", "←"]);
    expect(keyTokens("f2", true)).toEqual(["F2"]);
  });

  it("matches the shortcut sheet's ? with Shift held", () => {
    expect(matchesKeys(press("?", { shiftKey: true }, "Slash"), "shift+?", true)).toBe(true);
    expect(matchesKeys(press("?", { shiftKey: true }, "Slash"), "shift+?", false)).toBe(true);
    expect(matchesKeys(press("/", {}, "Slash"), "shift+?", true)).toBe(false);
  });
});
