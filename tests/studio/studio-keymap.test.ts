// Outcome (t14m decision): every Studio chord is the app's, before the terminal, on both hosts; off macOS a chord
// that would collide with a shell control key takes its Ctrl+Shift form (Herdr), and bare Ctrl keys stay the shell's.
// Faults detected: Ctrl/Cmd+Alt+B and registered command keys swallowed by xterm, Studio stealing Ctrl+B / Ctrl+K
// from the shell off macOS, the sheet and status bar showing keys that do nothing, macOS keys changing.
import { describe, expect, it } from "vitest";
import { DESKTOP_MENU_SHORTCUTS } from "@matrix-os/ui/desktop";
import {
  NEW_AGENT_SESSION_SHORTCUT, NEW_FOLDER_SHORTCUT, OPEN_IN_NEW_WINDOW_SHORTCUT,
  platformShortcut, shortcutEntries, studioChordAction, studioCommandForEvent, STUDIO_CORE_SHORTCUTS,
} from "@matrix-os/ui/studio";

// Hamed via t14m (13:0x, supersedes Decision 41): ⌘⇧N New agent session (Figma L7.1 3184:125248), ⌘⌥N New folder,
// ⌘⌥O Open in new window. Off macOS the Herdr forms, the same on both hosts (Ctrl+Shift+N is the browser's).
// Faults: two actions on one chord, the New… menu and the sheet disagreeing, a browser-reserved key on Web.
describe("L7.1 keys", () => {
  it("are one shared set, with distinct chords, and the off-macOS forms Hamed chose", () => {
    expect([NEW_AGENT_SESSION_SHORTCUT, NEW_FOLDER_SHORTCUT, OPEN_IN_NEW_WINDOW_SHORTCUT]).toEqual(["Mod+Shift+N", "Mod+Alt+N", "Mod+Alt+O"]);
    expect(platformShortcut(NEW_AGENT_SESSION_SHORTCUT, false)).toBe("Ctrl+Alt+Shift+N");
    expect(platformShortcut(NEW_FOLDER_SHORTCUT, false)).toBe("Ctrl+Alt+N");
    expect(platformShortcut(OPEN_IN_NEW_WINDOW_SHORTCUT, false)).toBe("Ctrl+Alt+O");
    expect(DESKTOP_MENU_SHORTCUTS).toMatchObject({ newFolder: NEW_FOLDER_SHORTCUT, openInNewWindow: OPEN_IN_NEW_WINDOW_SHORTCUT });
    const chords = Object.values(DESKTOP_MENU_SHORTCUTS);
    expect(new Set(chords).size).toBe(chords.length);
    expect(chords).not.toContain(NEW_AGENT_SESSION_SHORTCUT);
  });
});

const key = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}, keyName = code.replace(/^Key|^Digit/, "").toLowerCase()) =>
  ({ code, key: keyName, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

describe("Studio chords", () => {
  it("macOS keeps ⌘ chords", () => {
    expect(studioChordAction(key("KeyK", { metaKey: true }), true)).toEqual({ type: "palette" });
    expect(studioChordAction(key("KeyB", { metaKey: true }), true)).toEqual({ type: "sidebar" });
    expect(studioChordAction(key("KeyB", { metaKey: true, altKey: true }), true)).toEqual({ type: "right-panel" });
    expect(studioChordAction(key("Digit2", { metaKey: true }, "2"), true)).toEqual({ type: "tab", index: 2 });
    expect(studioChordAction(key("Digit3", { metaKey: true, ctrlKey: true }, "3"), true)).toEqual({ type: "view", view: "studio" });
  });

  it("off macOS the shell-colliding chords take Ctrl+Shift, and bare Ctrl stays the shell's", () => {
    expect(studioChordAction(key("KeyK", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "palette" });
    expect(studioChordAction(key("KeyB", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "sidebar" });
    expect(studioChordAction(key("KeyK", { ctrlKey: true }), false)).toBeNull();
    expect(studioChordAction(key("KeyB", { ctrlKey: true }), false)).toBeNull();
    expect(studioChordAction(key("KeyB", { ctrlKey: true, altKey: true }), false)).toEqual({ type: "right-panel" });
    expect(studioChordAction(key("Digit1", { ctrlKey: true }, "1"), false)).toEqual({ type: "tab", index: 1 });
  });

  it("plain typing is never a chord", () => {
    expect(studioChordAction(key("KeyB"), false)).toBeNull();
    expect(studioChordAction(key("KeyK", { shiftKey: true }), true)).toBeNull();
  });

  it("the sheet and status bar show the platform form", () => {
    const palette = STUDIO_CORE_SHORTCUTS.find((entry) => entry.id === "studio.palette")!;
    const sidebar = STUDIO_CORE_SHORTCUTS.find((entry) => entry.id === "studio.sidebar")!;
    expect([palette.shortcut, palette.otherShortcut]).toEqual(["Mod+K", "Ctrl+Shift+K"]);
    expect([sidebar.shortcut, sidebar.otherShortcut]).toEqual(["Mod+B", "Ctrl+Shift+B"]);
  });
});

// WS-1 ENG-757: the terminal's bindings (terminal-keyboard.ts) are the one source the sheet shows; aliases stay out.
// Fault: the sheet listing a pane key the terminal does not bind (visual QA: Ctrl+Shift+E vs Ctrl+Alt+Shift+D).
describe("terminal pane keys on the sheet", () => {
  const pane = (mac: boolean, platform: string) => Object.fromEntries(shortcutEntries([], "", [], mac, platform)
    .filter((entry) => entry.group === "Terminal panes").map((entry) => [entry.id, entry.shortcut]));

  it("follow the terminal's own bindings on Linux, Windows and macOS", () => {
    expect(pane(false, "Linux x86_64")).toMatchObject({ "terminal.split-right": "Ctrl+Shift+D", "terminal.split-down": "Ctrl+Alt+Shift+D", "terminal.zoom": "Ctrl+Alt+Shift+Enter", "terminal.focus": "Ctrl+Shift+←→" });
    expect(pane(false, "Win32")).toMatchObject({ "terminal.focus": "Ctrl+Alt+←→", "terminal.split-down": "Ctrl+Alt+Shift+D" });
    expect(pane(true, "MacIntel")).toMatchObject({ "terminal.split-right": "Meta+D", "terminal.split-down": "Shift+Meta+D", "terminal.zoom": "Shift+Meta+Enter", "terminal.focus": "Alt+Meta+←→" });
  });
});

describe("registered command shortcuts", () => {
  const commands = [
    { id: "ws14.matrix-agent.dock", title: "Dock Matrix agent", group: "Matrix", shortcut: "Mod+Alt+J", run: () => undefined },
    { id: "brain.capture", title: "Capture to Brain", group: "Brain", shortcut: "Mod+Shift+C", run: () => undefined },
    { id: "plain", title: "Plain", group: "X", shortcut: "Mod+J", run: () => undefined },
    { id: "flagged", title: "Flagged", group: "X", shortcut: "Mod+Alt+L", flag: "off", run: () => undefined },
  ];
  const on = (flag: string) => flag !== "off";

  it("match on macOS as written", () => {
    expect(studioCommandForEvent(key("KeyJ", { metaKey: true, altKey: true }), commands, on, true)?.id).toBe("ws14.matrix-agent.dock");
    expect(studioCommandForEvent(key("KeyC", { metaKey: true, shiftKey: true }), commands, on, true)?.id).toBe("brain.capture");
  });

  it("match off macOS in their Herdr form; bare Ctrl never matches; flag-off commands never match", () => {
    expect(platformShortcut("Mod+Alt+J", false)).toBe("Ctrl+Alt+J");
    expect(platformShortcut("Mod+Shift+C", false)).toBe("Ctrl+Alt+Shift+C");
    expect(platformShortcut("Mod+J", false)).toBe("Ctrl+Shift+J");
    expect(studioCommandForEvent(key("KeyJ", { ctrlKey: true, altKey: true }), commands, on, false)?.id).toBe("ws14.matrix-agent.dock");
    expect(studioCommandForEvent(key("KeyJ", { ctrlKey: true, shiftKey: true }), commands, on, false)?.id).toBe("plain");
    expect(studioCommandForEvent(key("KeyJ", { ctrlKey: true }), commands, on, false)).toBeNull();
    expect(studioCommandForEvent(key("KeyL", { ctrlKey: true, altKey: true }), commands, on, false)).toBeNull();
  });
});
