// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { dispatchLibraryCommand } from "../../shell/LibraryContext.js";
import { defaults, rebind } from "./preferences.js";
import { useLibraryKeys } from "./use-library-keys.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.body.replaceChildren();
});

it("consumes Electron's real renderer dispatch once using the live assignment", () => {
  const onAction = vi.fn();
  renderHook(() => useLibraryKeys({ onAction, onChoice: vi.fn() }));
  const otherListener = vi.fn();
  window.addEventListener("studio-library-command", otherListener);
  try {
    act(() => expect(dispatchLibraryCommand("app.switch-3")).toBe(true));
    act(() => rebind("left", "Meta", defaults));
    act(() => expect(dispatchLibraryCommand("app.switch-3")).toBe(true));
    expect(onAction.mock.calls).toEqual([[{ type: "place", i: 2 }], [{ type: "tab", i: 2 }]]);
    expect(otherListener).not.toHaveBeenCalled();
    expect(dispatchLibraryCommand("app.reopen")).toBe(false);
    expect(otherListener).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("studio-library-command", otherListener);
  }
});

it("leaves Ctrl+Cmd+3 available outside Library and consumes it when mounted", () => {
  const onAction = vi.fn();
  const { rerender } = renderHook(({ enabled }) => useLibraryKeys({ enabled, onAction, onChoice: vi.fn() }), {
    initialProps: { enabled: false },
  });
  const entry = vi.fn();
  window.addEventListener("keydown", entry);
  try {
    const press = () => fireEvent.keyDown(document.body, { key: "3", code: "Digit3", metaKey: true, ctrlKey: true });
    press();
    rerender({ enabled: true });
    press();
    expect(entry).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls).toEqual([[{ type: "machine", i: 2 }]]);
  } finally {
    window.removeEventListener("keydown", entry);
  }
});

it("number-selects only while a quick view is open and ignores held repeats", () => {
  const onAction = vi.fn();
  const onChoice = vi.fn(() => true);
  const { result } = renderHook(() => useLibraryKeys({ onAction, onChoice }));
  const input = document.createElement("textarea");
  document.body.append(input);
  input.focus();
  fireEvent.keyDown(input, { code: "Digit1", key: "1", metaKey: true, altKey: true });
  expect(document.activeElement).not.toBe(input);
  expect(result.current.quick).toBe("session");
  expect(onAction).toHaveBeenCalledWith({ type: "view", target: { kind: -1 } });
  fireEvent.keyDown(document.body, { code: "Digit2", key: "2", repeat: true });
  expect(onChoice).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { code: "Digit2", key: "2" });
  expect(onChoice).toHaveBeenCalledExactlyOnceWith(1, "session");
  expect(result.current.quick).toBeNull();
  fireEvent.keyDown(document.body, { code: "KeyP", key: "π", altKey: true });
  expect(result.current.quick).toBe("directory");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(result.current.quick).toBeNull();
  expect(onAction).not.toHaveBeenCalledWith({ type: "escape" });
});

it("sets the hold hints even before a digit and clears them on blur and keyup", () => {
  const { result } = renderHook(() => useLibraryKeys({ onAction: vi.fn(), onChoice: vi.fn() }));
  fireEvent.keyDown(document.body, { code: "AltLeft", key: "Alt", altKey: true });
  expect(result.current.hint).toBe("session");
  expect(document.documentElement.dataset.hints).toBe("session");
  expect(document.documentElement.hasAttribute("data-places")).toBe(true);
  fireEvent.keyUp(document.body, { code: "AltLeft", key: "Alt" });
  expect(result.current.hint).toBe("");
  fireEvent.keyDown(document.body, { code: "MetaLeft", key: "Meta", metaKey: true });
  expect(result.current.hint).toBe("place");
  fireEvent.blur(window);
  expect(document.documentElement.dataset.hints).toBeUndefined();
});

it("leaves the focused terminal's Ctrl+K and Escape available while routing Command", () => {
  const onAction = vi.fn();
  renderHook(() => useLibraryKeys({ onAction, onChoice: vi.fn() }));
  const terminal = document.createElement("textarea");
  terminal.className = "xterm-helper-textarea";
  document.body.append(terminal);
  fireEvent.keyDown(terminal, { code: "KeyK", key: "k", ctrlKey: true });
  fireEvent.keyDown(terminal, { code: "Escape", key: "Escape" });
  expect(onAction).not.toHaveBeenCalled();
  fireEvent.keyDown(terminal, { code: "KeyK", key: "k", metaKey: true });
  expect(onAction).toHaveBeenCalledExactlyOnceWith({ type: "find" });
});
