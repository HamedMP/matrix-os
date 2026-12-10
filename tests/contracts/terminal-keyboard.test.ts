import { describe, expect, it } from "vitest";
import {
  resolveTerminalShortcut,
  terminalDefaultBindings,
  terminalBindings,
  TerminalKeyboardPreferencesSchema,
  TerminalKeyboardPreferencesResponseSchema,
  TerminalPaneActionSchema,
} from "../../packages/contracts/src/terminal-keyboard";
const event = (key: string, options = {}) => ({
  type: "keydown",
  key,
  isMac: true,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  ...options,
});
const prefs = () => TerminalKeyboardPreferencesSchema.parse({});
describe("terminal shortcuts", () => {
  it.each([
    ["ArrowLeft", "\x01"],
    ["ArrowRight", "\x05"],
    ["Backspace", "\x15"],
  ])("maps Cmd %s to shell editing", (key, data) => {
    expect(
      resolveTerminalShortcut(event(key, { metaKey: true }), prefs()),
    ).toEqual({ kind: "input", data });
  });
  it.each([
    ["ArrowLeft", "\x1bb"],
    ["ArrowRight", "\x1bf"],
    ["Backspace", "\x1b\x7f"],
  ])("maps Option %s", (key, data) => {
    expect(
      resolveTerminalShortcut(event(key, { altKey: true }), prefs()),
    ).toEqual({ kind: "input", data });
  });
  it.each(["Left", "Right", "Up", "Down"])(
    "focus and resize %s",
    (direction) => {
      expect(
        resolveTerminalShortcut(
          event(`Arrow${direction}`, { metaKey: true, altKey: true }),
          prefs(),
        ),
      ).toEqual({
        kind: "pane",
        action: { type: "focus", direction: direction.toLowerCase() },
      });
      expect(
        resolveTerminalShortcut(
          event(`Arrow${direction}`, {
            metaKey: true,
            altKey: true,
            shiftKey: true,
          }),
          prefs(),
        ),
      ).toEqual({
        kind: "pane",
        action: { type: "resize", direction: direction.toLowerCase() },
      });
    },
  );
  it("splits and maximizes without leaking input", () => {
    expect(
      resolveTerminalShortcut(event("d", { metaKey: true }), prefs()),
    ).toEqual({ kind: "pane", action: { type: "split", direction: "right" } });
    expect(
      resolveTerminalShortcut(
        event("D", { metaKey: true, shiftKey: true }),
        prefs(),
      ),
    ).toEqual({ kind: "pane", action: { type: "split", direction: "down" } });
    expect(
      resolveTerminalShortcut(
        event("Enter", { metaKey: true, shiftKey: true }),
        prefs(),
      ),
    ).toEqual({ kind: "pane", action: { type: "fullscreen" } });
    expect(
      resolveTerminalShortcut(event("ArrowUp", { metaKey: true }), prefs()),
    ).toEqual({ kind: "pane", action: { type: "scroll", edge: "top" } });
    expect(
      resolveTerminalShortcut(event("ArrowDown", { metaKey: true }), prefs()),
    ).toEqual({ kind: "pane", action: { type: "scroll", edge: "bottom" } });
  });
  it("preserves composition, AltGraph, selection modifiers and foreign-platform keys", () => {
    for (const extra of [
      { isComposing: true },
      { type: "keyup" },
      { type: "keypress" },
      { shiftKey: true },
      { ctrlKey: true },
      { isMac: false },
    ]) {
      expect(
        resolveTerminalShortcut(
          event("ArrowLeft", { metaKey: true, ...extra }),
          prefs(),
        ),
      ).toBeNull();
    }
    expect(
      resolveTerminalShortcut(
        event("ArrowLeft", { altKey: true, ctrlKey: true }),
        prefs(),
      ),
    ).toBeNull();
  });
  it("consumes repeated destructive shortcuts without repeating actions; allows repeated movement", () => {
    expect(
      resolveTerminalShortcut(
        event("d", { metaKey: true, repeat: true }),
        prefs(),
      ),
    ).toEqual({ kind: "consume" });
    expect(
      resolveTerminalShortcut(
        event("ArrowLeft", { metaKey: true, repeat: true }),
        prefs(),
      ),
    ).toEqual({ kind: "input", data: "\x01" });
  });
  it("provides prefix fallback and consumes cancellation/unknown prefix keys", () => {
    expect(
      resolveTerminalShortcut(event("g", { ctrlKey: true }), prefs()),
    ).toEqual({ kind: "prefix" });
    expect(resolveTerminalShortcut(event("v"), prefs(), true)).toEqual({
      kind: "pane",
      action: { type: "split", direction: "right" },
    });
    expect(resolveTerminalShortcut(event("h"), prefs(), true)).toEqual({
      kind: "pane",
      action: { type: "focus", direction: "left" },
    });
    expect(resolveTerminalShortcut(event("Escape"), prefs(), true)).toEqual({
      kind: "consume",
    });
    expect(resolveTerminalShortcut(event("q"), prefs(), true)).toEqual({
      kind: "consume",
    });
  });
  it("supports remapping, disabling and passthrough", () => {
    const p = TerminalKeyboardPreferencesSchema.parse({
      overrides: { "split-right": "Ctrl+Shift+Y", "word-left": null },
    });
    expect(
      resolveTerminalShortcut(event("Y", { ctrlKey: true, shiftKey: true }), p),
    ).toEqual({ kind: "pane", action: { type: "split", direction: "right" } });
    expect(
      resolveTerminalShortcut(event("d", { metaKey: true }), p),
    ).toBeNull();
    expect(
      resolveTerminalShortcut(event("ArrowLeft", { altKey: true }), p),
    ).toBeNull();
    expect(
      resolveTerminalShortcut(event("d", { metaKey: true }), {
        profile: "passthrough",
        overrides: {},
      }),
    ).toBeNull();
  });
  it.each(["linux", "windows"] as const)("advertises and dispatches primary pane keys on %s", (platform) => {
    const bindings = terminalDefaultBindings("mac", platform);
    const windows = platform === "windows";
    expect(bindings["split-down"]).toBe("Ctrl+Alt+Shift+D");
    expect(bindings["split-right"]).toBe("Ctrl+Shift+D");
    expect(bindings.fullscreen).toBe("Ctrl+Alt+Shift+Enter");
    for (const direction of ["left", "right", "up", "down"] as const) {
      const key = `Arrow${direction[0].toUpperCase()}${direction.slice(1)}`;
      expect(bindings[`focus-${direction}`]).toBe(`${windows ? "Ctrl+Alt" : "Ctrl+Shift"}+${key}`);
      const focus = (altKey: boolean, shiftKey: boolean) => resolveTerminalShortcut(
        event(key, { isMac: false, platform, ctrlKey: true, altKey, shiftKey }), prefs(),
      );
      const action = { kind: "pane", action: { type: "focus", direction } };
      expect(focus(false, true)).toEqual(action);
      expect(focus(true, false)).toEqual(windows ? action : null);
    }
    const press = (key: string, altKey: boolean, shiftKey = true) => resolveTerminalShortcut(
      event(key, { isMac: false, platform, ctrlKey: true, altKey, shiftKey }), prefs(),
    );
    expect(press("D", false)).toEqual({ kind: "pane", action: { type: "split", direction: "right" } });
    expect(press("D", true)).toEqual(press("E", false));
    expect(press("E", false)).toEqual({ kind: "pane", action: { type: "split", direction: "down" } });
    expect(press("Enter", true)).toEqual(press("Enter", false));
    expect(press("Enter", false)).toEqual({ kind: "pane", action: { type: "fullscreen" } });
    for (const key of ["d", "w", "t", "l"]) expect(press(key, false, false)).toBeNull();
  });
  it("gives explicit remaps priority over aliases and respects disabled pane commands", () => {
    const press = (key: string, overrides: Record<string, string | null>) => resolveTerminalShortcut(
      event(key, { isMac: false, platform: "windows", ctrlKey: true, shiftKey: true }),
      TerminalKeyboardPreferencesSchema.parse({ overrides }),
    );
    expect(press("E", { close: "Ctrl+Shift+E" })).toEqual({ kind: "pane", action: { type: "close" } });
    expect(press("E", { "split-down": null })).toBeNull();
    expect(press("Enter", { fullscreen: "Ctrl+Alt+Y" })).toBeNull();
  });
  it("preserves an existing override that already uses a new default", () => {
    const saved = TerminalKeyboardPreferencesResponseSchema.parse({ preferences: { keyboard: {
      overrides: { close: "Ctrl+Alt+Shift+D", "line-end": "Ctrl+Alt+ArrowLeft" },
    } } }).preferences.keyboard;
    expect(terminalBindings(saved, "windows")).toMatchObject({
      "split-down": "Ctrl+Shift+E", "focus-left": "Ctrl+Shift+ArrowLeft", close: "Ctrl+Alt+Shift+D",
    });
    expect(resolveTerminalShortcut(event("D", {
      isMac: false, platform: "windows", ctrlKey: true, altKey: true, shiftKey: true,
    }), saved)).toEqual({ kind: "pane", action: { type: "close" } });
  });
  it("standard profile has cross-platform pane shortcuts and preserves OS editing", () => {
    const p = TerminalKeyboardPreferencesSchema.parse({ profile: "standard" });
    expect(
      resolveTerminalShortcut(
        event("d", { ctrlKey: true, shiftKey: true, isMac: false }),
        p,
      ),
    ).toEqual({ kind: "pane", action: { type: "split", direction: "right" } });
    expect(
      resolveTerminalShortcut(event("ArrowLeft", { altKey: true }), p),
    ).toBeNull();
  });
  it("reads legacy Ctrl+V overrides without reviving defaults or losing unrelated preferences", () => {
    const result = TerminalKeyboardPreferencesResponseSchema.parse({ preferences: { keyboard: {
      profile: "standard",
      overrides: { "split-right": "Ctrl+v", "split-down": "Ctrl+Shift+D", "word-left": null },
    } } });
    expect(result.preferences.keyboard).toEqual({
      profile: "standard",
      overrides: { "split-right": null, "split-down": "Ctrl+Shift+D", "word-left": null },
    });
  });
  it("does not migrate an oversized Ctrl+V binding that was never valid", () => {
    expect(TerminalKeyboardPreferencesResponseSchema.safeParse({ preferences: { keyboard: {
      overrides: { "split-right": `${" ".repeat(65)}Ctrl+V` },
    } } }).success).toBe(false);
  });
  it("does not repair other malformed fields when reading a legacy Ctrl+V override", () => {
    expect(TerminalKeyboardPreferencesResponseSchema.safeParse({ preferences: { keyboard: {
      profile: "standard",
      overrides: { "split-right": "Ctrl+V", "split-down": "not a shortcut" },
    } } }).success).toBe(false);
  });
  it("reserves Ctrl+V for clipboard paste instead of accepting an unreachable override", () => {
    expect(TerminalKeyboardPreferencesSchema.safeParse({
      overrides: { "split-right": "Ctrl+V" },
    }).success).toBe(false);
  });
  it("rejects invalid/unbounded/colliding bindings and action payloads", () => {
    for (const overrides of [
      { "split-right": "Ctrl+Shift+F" },
      { "split-right": "Alt+Shift+C" },
      { "split-right": "Meta+ArrowLeft" },
      { "split-right": "Meta+C" },
      { unknown: "Ctrl+X" },
      { "split-right": "x".repeat(100) },
      { "split-right": "Ctrl+Shift+X", "split-down": "Ctrl+Shift+X" },
      { "split-right": "not a shortcut" },
    ])
      expect(
        TerminalKeyboardPreferencesSchema.safeParse({ overrides }).success,
      ).toBe(false);
    expect(
      TerminalPaneActionSchema.safeParse({ type: "split", direction: "left" })
        .success,
    ).toBe(false);
    expect(
      TerminalPaneActionSchema.safeParse({ type: "fullscreen", command: "rm" })
        .success,
    ).toBe(false);
  });
});
