import { describe, expect, it } from "vitest";
import { conflictFor, effectiveKeys, keysFromEvent, keyTokensFor, shortcutGroups } from "./shortcuts";

const commands = [
  { id: "terminal.new", title: "New terminal", keys: "mod+t", group: "Terminals" },
  { id: "chat.new", title: "New chat", keys: "mod+n", group: "Chat" },
  { id: "terminal.split-right", title: "Split right", keys: "mod+d", group: "Panes" },
  { id: "tab.go-1", title: "Go to tab 1", keys: "mod+1", group: "Tabs" },
  { id: "theme.toggle", title: "Switch light / dark", group: "View" },
];

// The Shortcuts page lists what is really bound, and a rebinding can't steal another command's keys.
describe("shortcutGroups", () => {
  it("groups bound commands like Figma and leaves out unbound ones and tab families", () => {
    const groups = shortcutGroups(commands, {});
    expect(groups.map((group) => group.title)).toEqual(["Tabs", "Terminal panes", "Chat"]);
    expect(groups[0]!.rows.map((row) => row.id)).toEqual(["terminal.new"]);
  });

  it("shows overrides, cleared bindings and search", () => {
    const groups = shortcutGroups(commands, { "terminal.new": "mod+shift+t", "chat.new": "" }, "new");
    const rows = groups.flatMap((group) => group.rows);
    expect(rows.find((row) => row.id === "terminal.new")).toMatchObject({ keys: "mod+shift+t", changed: true });
    expect(rows.find((row) => row.id === "chat.new")).toMatchObject({ keys: null, changed: true });
    expect(rows.some((row) => row.id === "terminal.split-right")).toBe(false);
  });
});

describe("conflictFor", () => {
  it("names the command that already uses the keys, after overrides", () => {
    expect(conflictFor("Mod+N", "terminal.new", commands, {})?.id).toBe("chat.new");
    expect(conflictFor("mod+n", "terminal.new", commands, { "chat.new": "mod+shift+n" })).toBeNull();
    expect(effectiveKeys(commands[0]!, { "terminal.new": "" })).toBeNull();
  });
});

describe("keysFromEvent", () => {
  const press = (key: string, code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({ key, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
  it("records ⌘⇧D on macOS and Ctrl+Shift+D elsewhere as mod+shift+d", () => {
    expect(keysFromEvent(press("D", "KeyD", { metaKey: true, shiftKey: true }), true)).toBe("mod+shift+d");
    expect(keysFromEvent(press("D", "KeyD", { ctrlKey: true, shiftKey: true }), false)).toBe("mod+shift+d");
  });
  it("waits while only modifiers are down and refuses plain typing", () => {
    expect(keysFromEvent(press("Meta", "MetaLeft", { metaKey: true }), true)).toBeNull();
    expect(keysFromEvent(press("a", "KeyA"), true)).toBeNull();
    expect(keysFromEvent(press("F5", "F5"), true)).toBe("f5");
  });
});

describe("keyTokensFor", () => {
  it("draws keycaps in Figma order", () => {
    expect(keyTokensFor("mod+shift+a", true)).toEqual(["⌘", "⇧", "A"]);
    expect(keyTokensFor("mod+shift+a", false)).toEqual(["Ctrl", "Shift", "A"]);
  });
});
