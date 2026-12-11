// Web Studio Herdr keys: the browser keeps ⌘T/⌘W/⌘N, so Web uses ⌥⇧T/⌥⇧W/⌥⇧N; F2 renames; ⌘F finds on macOS.
// Faults detected: stealing shell keys (⌃W, ⌃F off macOS) or browser-reserved combos the page never receives.
import { describe, expect, it } from "vitest";
import { webStudioTerminalHints, webStudioTerminalKey } from "../../shell/src/components/studio/web-studio-terminal-keys";

const key = (k: string, code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({ key: k, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

describe("webStudioTerminalKey", () => {
  it("maps F2, ⌘F and the ⌥⇧ alternates", () => {
    expect(webStudioTerminalKey(key("F2", "F2"), true)).toBe("rename");
    expect(webStudioTerminalKey(key("f", "KeyF", { metaKey: true }), true)).toBe("find");
    expect(webStudioTerminalKey(key("T", "KeyT", { altKey: true, shiftKey: true }), true)).toBe("new-terminal");
    expect(webStudioTerminalKey(key("W", "KeyW", { altKey: true, shiftKey: true }), false)).toBe("close");
    expect(webStudioTerminalKey(key("w", "KeyW", { altKey: true, metaKey: true }), true)).toBe("end-terminal");
    expect(webStudioTerminalKey(key("w", "KeyW", { altKey: true, ctrlKey: true }), false)).toBe("end-terminal");
    expect(webStudioTerminalKey(key("N", "KeyN", { altKey: true, shiftKey: true }), false)).toBe("new-chat");
  });

  // Fault: the shortcut sheet promises Ctrl+Shift+F "Find in terminal" off macOS, but nothing answered it.
  it("finds with Ctrl+Shift+F off macOS, as the shortcut sheet says", () => {
    expect(webStudioTerminalKey(key("F", "KeyF", { ctrlKey: true, shiftKey: true }), false)).toBe("find");
    expect(webStudioTerminalKey(key("F", "KeyF", { ctrlKey: true, shiftKey: true }), true)).toBeNull();
  });

  it("leaves shell and browser keys alone", () => {
    expect(webStudioTerminalKey(key("w", "KeyW", { ctrlKey: true }), false)).toBeNull();
    expect(webStudioTerminalKey(key("f", "KeyF", { ctrlKey: true }), false)).toBeNull();
    expect(webStudioTerminalKey(key("t", "KeyT", { metaKey: true }), true)).toBeNull();
    expect(webStudioTerminalKey(key("t", "KeyT", { altKey: true }), true)).toBeNull();
  });

  it("names the alternates in the hint row", () => {
    expect(webStudioTerminalHints(true)).toEqual([{ keys: "⌥⇧T", label: "new terminal" }, { keys: "⌥⇧W", label: "close" }]);
    expect(webStudioTerminalHints(false)[0]!.keys).toBe("Alt+Shift+T");
  });
});
