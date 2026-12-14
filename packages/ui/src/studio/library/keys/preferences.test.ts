// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { defaults, parseMode, placeKeys, rebind, reloadBindings, resetBindings, savedModes, saveModes, saveWindowTabs, windowTabs } from "./preferences.js";
import { closeTarget, hintMode, tabShortcut, viewShortcut } from "./shortcuts.js";

afterEach(() => localStorage.clear());

it("swaps number groups and applies their new binding to selection, hints and close", () => {
  const keys = rebind("left", "Meta", defaults);
  expect(keys.top).toBe("Alt");
  expect(hintMode({ metaKey: true }, false, keys)).toBe("session");
  expect(tabShortcut({ altKey: true, code: "Digit4" }, false, keys)).toEqual({ type: "place", i: 3 });
  expect(closeTarget({ altKey: true, code: "KeyW" }, keys)).toBe("top");
  expect(closeTarget({ metaKey: true, code: "KeyW" }, keys)).toBe("left");
  expect(reloadBindings()).toEqual(keys);

  const changed = rebind("directory", "Ctrl", keys);
  expect(placeKeys(changed)).toEqual(["⌃C", "⌃P", "⌃S"]);
  expect(viewShortcut({ ctrlKey: true, code: "KeyS" }, false, changed)).toEqual({ section: 2 });
  expect(viewShortcut({ altKey: true, code: "KeyS" }, false, changed)).toBeUndefined();
  resetBindings();
  expect(closeTarget({ altKey: true, code: "KeyW" }, reloadBindings())).toBe("left");
  expect(closeTarget({ metaKey: true, code: "KeyW" }, reloadBindings())).toBe("top");
});

it("validates saved bindings, including the previous default storage format", () => {
  localStorage.setItem("studio.library.shortcuts.v1", JSON.stringify({ ...defaults, directory: "Meta+Ctrl" }));
  expect(reloadBindings()).toEqual(defaults);
  const keys = rebind("directory", "Meta+Shift", defaults);
  expect(reloadBindings()).toEqual(keys);
  localStorage.setItem("studio.library.shortcuts.v1", JSON.stringify({ ...keys, top: keys.left }));
  expect(reloadBindings()).toEqual(defaults);
});

it("validates JSON modes, normalizes names, and retains them across reads", () => {
  const spec = { name: "Review", layout: "Switcher", view: "Agents", group: "Checkout", status: "Needs you" } as const;
  expect(parseMode(JSON.stringify({ ...spec, name: " Review " }))).toEqual(spec);
  for (const patch of [{ layout: "Other" }, { command: "run" }, { name: "" }, { status: "wrong" }]) {
    expect(() => parseMode(JSON.stringify({ ...spec, ...patch }))).toThrow();
  }
  expect(() => parseMode(" ".repeat(1501))).toThrow("1,500");
  expect(saveModes([spec])).toBe(true);
  expect(savedModes()).toEqual([spec]);
});

it("defaults separate-window tabs to top and remembers the chosen position", () => {
  expect(windowTabs()).toBe("top");
  expect(saveWindowTabs("left")).toBe(true);
  expect(windowTabs()).toBe("left");
});
