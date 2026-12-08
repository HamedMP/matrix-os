// @vitest-environment jsdom
// Outcome: Electron Studio opens a view only through the launch gate (WS-2 security review).
// Fault detected: an unregistered or third-party view id reaching the native Desktop/Canvas mode store.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

import { useClientViewMode, useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";
import { useNativeDesktopMode } from "@desktop/renderer/src/stores/native-desktop-mode";

afterEach(cleanup);

describe("Electron Studio view launch gate", () => {
  it("reports the visible view before hydration and while Studio flags are off", () => {
    useNativeDesktopMode.setState({ mode: "canvas" });
    useStudioShell.setState({ active: true, hydrated: false });
    const { result, rerender } = renderHook(({ available }) => useClientViewMode(available), {
      initialProps: { available: true },
    });
    expect(result.current).toBe("canvas");
    act(() => { useStudioShell.setState({ hydrated: true }); });
    expect(result.current).toBe("studio");
    rerender({ available: false });
    expect(result.current).toBe("canvas");
  });

  it("refuses an unregistered view id and falls back to Studio without touching the native mode", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    useStudioShell.setState({ active: false, lastNonStudioView: "desktop" });
    const modeBefore = useNativeDesktopMode.getState().mode;
    useStudioShell.getState().setView("acme-view" as never);
    expect(useStudioShell.getState()).toMatchObject({ active: true, lastNonStudioView: "desktop" });
    expect(useNativeDesktopMode.getState().mode).toBe(modeBefore);
    expect(warn).toHaveBeenCalledWith("[studio] view launch refused:", "missing");
    warn.mockRestore();
  });
});
