// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useComputerNumberKeys } from "../../packages/ui/src/studio/shell/use-computer-number-keys";

// Hamed 2026-12-13: switch computers from the keyboard like tabs. Faults caught: Option+digit ignored because macOS
// types a symbol, ⌘/⌃ chords stolen, a missing computer selected, and keys reaching the terminal after a switch.
afterEach(cleanup);

describe("⌥ number keys for computers", () => {
  it("selects the Nth computer, the last on ⌥9 and all on ⌥0", () => {
    const onSelect = vi.fn();
    renderHook(() => useComputerNumberKeys(["local", "ssh:ci", "computer:primary"], onSelect));
    fireEvent.keyDown(window, { key: "™", code: "Digit2", altKey: true });
    fireEvent.keyDown(window, { key: "ª", code: "Digit9", altKey: true });
    fireEvent.keyDown(window, { key: "º", code: "Digit0", altKey: true });
    expect(onSelect.mock.calls).toEqual([["ssh:ci"], ["computer:primary"], ["all"]]);
  });

  it("leaves other chords and missing computers alone", () => {
    const onSelect = vi.fn();
    renderHook(() => useComputerNumberKeys(["local"], onSelect));
    fireEvent.keyDown(window, { key: "1", code: "Digit1", metaKey: true });
    fireEvent.keyDown(window, { key: "1", code: "Digit1", altKey: true, shiftKey: true });
    const missing = new KeyboardEvent("keydown", { key: "£", code: "Digit3", altKey: true, cancelable: true });
    window.dispatchEvent(missing);
    expect(onSelect).not.toHaveBeenCalled();
    expect(missing.defaultPrevented).toBe(false);
  });
});
