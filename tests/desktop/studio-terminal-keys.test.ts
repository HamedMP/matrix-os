// Herdr terminal keys in Electron Studio (spec 2706 "Shortcuts (macOS)"): F2 rename, Cmd+F find,
// Cmd+P / Cmd+Shift+P picker, Cmd+Shift+W hide pane; off macOS Cmd+X is Ctrl+Shift+X.
// Faults detected: Cmd+W (close) or Cmd+Shift+F (search all output) captured as hide/find; modified F2 stolen.
import { describe, expect, it } from "vitest";
import { studioTerminalKey } from "@desktop/renderer/src/features/studio/use-studio-terminal-keys";

const key = (k: string, code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({ key: k, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

describe("studioTerminalKey", () => {
  it("maps the macOS Herdr keys", () => {
    expect(studioTerminalKey(key("F2", "F2"), true)).toBe("rename");
    expect(studioTerminalKey(key("f", "KeyF", { metaKey: true }), true)).toBe("find");
    expect(studioTerminalKey(key("p", "KeyP", { metaKey: true }), true)).toBe("picker");
    expect(studioTerminalKey(key("P", "KeyP", { metaKey: true, shiftKey: true }), true)).toBe("picker");
    expect(studioTerminalKey(key("W", "KeyW", { metaKey: true, shiftKey: true }), true)).toBe("hide");
  });

  it("leaves other keys alone", () => {
    expect(studioTerminalKey(key("w", "KeyW", { metaKey: true }), true)).toBeNull();
    expect(studioTerminalKey(key("F", "KeyF", { metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(studioTerminalKey(key("F2", "F2", { shiftKey: true }), true)).toBeNull();
    expect(studioTerminalKey(key("f", "KeyF", { ctrlKey: true }), true)).toBeNull();
  });

  it("uses Ctrl+Shift off macOS", () => {
    expect(studioTerminalKey(key("F", "KeyF", { ctrlKey: true, shiftKey: true }), false)).toBe("find");
    expect(studioTerminalKey(key("P", "KeyP", { ctrlKey: true, shiftKey: true }), false)).toBe("picker");
    expect(studioTerminalKey(key("W", "KeyW", { ctrlKey: true, shiftKey: true }), false)).toBe("hide");
    expect(studioTerminalKey(key("p", "KeyP", { ctrlKey: true }), false)).toBeNull();
  });
});
