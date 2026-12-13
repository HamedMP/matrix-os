import { describe, expect, it } from "vitest";
import { defaults } from "./preferences.js";
import { choiceDigit, hintMode, libraryAction, nativeLibraryAction, numbered, viewShortcut } from "./shortcuts.js";

describe("Library navigation", () => {
  it("uses Cmd+Option+1–4 for session views without taking over direct number keys", () => {
    for (let digit = 1; digit <= 4; digit++) {
      const code = "Digit" + digit;
      expect(viewShortcut({ metaKey: true, altKey: true, code })).toEqual({ kind: digit - 2 });
      for (const mod of ["metaKey", "ctrlKey", "altKey"]) {
        expect(viewShortcut({ [mod]: true, code })).toBeUndefined();
      }
    }
  });

  it("uses physical C/P/S keys and keeps Cmd+Shift+C/P/S available while typing", () => {
    for (const [section, key] of ["C", "P", "S"].entries()) {
      const event = { altKey: true, code: "Key" + key, key: "ç" };
      expect(viewShortcut(event)).toEqual({ section });
      expect(viewShortcut(event, true)).toBeUndefined();
      expect(viewShortcut({ ...event, altKey: false, metaKey: true })).toBeUndefined();
      expect(viewShortcut({ ...event, isComposing: true })).toBeUndefined();
      expect(viewShortcut({ ...event, shiftKey: true })).toBeUndefined();
      expect(viewShortcut({ metaKey: true, shiftKey: true, code: event.code }, true)).toEqual({ section });
    }
  });

  it("numbers visible rows in grouped order and stops after nine", () => {
    expect(numbered([[9, 0], [], [12, 5, 7, 1, 2, 4, 8, 11, 13]])).toEqual([9, 0, 12, 5, 7, 1, 2, 4, 8]);
  });

  it("picks with an unmodified digit only while choosing outside an editor", () => {
    const event = { code: "Digit2" };
    expect(choiceDigit(event, true, false)).toBe(2);
    for (const patch of [{ isComposing: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { code: "Digit0" }]) {
      expect(choiceDigit({ ...event, ...patch }, true, false)).toBeUndefined();
    }
    expect(choiceDigit(event, true, true)).toBeUndefined();
    expect(choiceDigit(event, false, false)).toBeUndefined();
  });

  it("shows each row's hint on hold and clears it on release, modifier change, or typing", () => {
    expect(hintMode({ altKey: true })).toBe("session");
    expect(hintMode({ metaKey: true })).toBe("place");
    expect(hintMode({ altKey: true, metaKey: true })).toBe("");
    expect(hintMode({ altKey: true, shiftKey: true })).toBe("");
    expect(hintMode({ altKey: true }, true)).toBe("");
    expect(hintMode({})).toBe("");
  });

  it("routes direct numbers to the Library group, including Cmd+Ctrl+3 inside Studio", () => {
    const digit = { code: "Digit3" };
    expect(libraryAction({ ...digit, metaKey: true }, defaults)).toEqual({ type: "place", i: 2 });
    expect(libraryAction({ ...digit, altKey: true }, defaults)).toEqual({ type: "tab", i: 2 });
    expect(libraryAction({ ...digit, metaKey: true, ctrlKey: true }, defaults)).toEqual({ type: "machine", i: 2 });
    expect(libraryAction({ ...digit, ctrlKey: true }, defaults)).toEqual({ type: "space", i: 2 });
    expect(libraryAction({ ...digit, metaKey: true, ctrlKey: true, shiftKey: true }, defaults)).toBeUndefined();
  });

  it("routes Electron app-switch accelerators through the current binding and the detached override", () => {
    const swapped = { ...defaults, left: defaults.top, top: defaults.left };
    expect(nativeLibraryAction("app.switch-3", defaults)).toEqual({ type: "place", i: 2 });
    expect(nativeLibraryAction("app.switch-3", swapped)).toEqual({ type: "tab", i: 2 });
    expect(nativeLibraryAction("app.switch-3", defaults, true)).toEqual({ type: "tab", i: 2 });
    expect(nativeLibraryAction("tabs.close", swapped)).toEqual({ type: "close", row: "left" });
    expect(nativeLibraryAction("nav.settings", defaults)).toEqual({ type: "settings" });
    expect(nativeLibraryAction("app.switch-0", defaults)).toBeUndefined();
  });

  it("leaves Cmd+W/T/N and Cmd+digits to the browser and supports available chords", () => {
    const web = { browser: true };
    for (const code of ["KeyW", "KeyT", "KeyN", "Digit1", "Digit9"]) {
      expect(libraryAction({ code, metaKey: true }, defaults, web)).toBeUndefined();
      expect(libraryAction({ code, ctrlKey: true }, defaults, { ...web, mac: false })).toBeUndefined();
    }
    expect(libraryAction({ code: "KeyW", altKey: true }, defaults, web)).toEqual({ type: "close", row: "left" });
    expect(libraryAction({ code: "Digit9", altKey: true }, defaults, web)).toEqual({ type: "tab", i: 8 });
    expect(libraryAction({ code: "KeyT", altKey: true, shiftKey: true }, defaults, web)).toEqual({ type: "terminal" });
    expect(libraryAction({ code: "KeyN", altKey: true, shiftKey: true }, defaults, web)).toEqual({ type: "chat" });
  });

  it("closes the named row and navigates to overview, all computers, history and sheets", () => {
    const command = (code: string) => libraryAction({ code, metaKey: true }, defaults);
    expect(command("KeyW")).toEqual({ type: "close", row: "top" });
    expect(libraryAction({ code: "KeyW", altKey: true }, defaults)).toEqual({ type: "close", row: "left" });
    expect(command("Digit0")).toEqual({ type: "overview" });
    expect(libraryAction({ code: "Digit0", altKey: true }, defaults)).toEqual({ type: "machine", i: -1 });
    expect(command("BracketLeft")).toEqual({ type: "history", delta: -1 });
    expect(command("BracketRight")).toEqual({ type: "history", delta: 1 });
    expect(command("KeyN")).toEqual({ type: "chat" });
    expect(command("KeyT")).toEqual({ type: "terminal" });
    expect(command("KeyB")).toEqual({ type: "toggle" });
    expect(command("KeyK")).toEqual({ type: "find" });
    expect(command("Comma")).toEqual({ type: "settings" });
    expect(libraryAction({ key: "?", shiftKey: true }, defaults)).toEqual({ type: "keys" });
    expect(libraryAction({ key: "Escape" }, defaults)).toEqual({ type: "escape" });
  });
});
