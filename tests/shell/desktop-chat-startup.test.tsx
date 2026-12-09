// @vitest-environment jsdom
// Outcome: a view switch (Web Desktop <-> Studio) remounts the startup hook without replaying it.
// Faults detected: Chat reopening after the user closed it, a launch link reopening its app.
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDesktopChatStartup } from "../../shell/src/components/desktop/useDesktopChatStartup";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";

beforeEach(() => {
  useWindowManager.setState(useWindowManager.getInitialState(), true);
  useDesktopMode.setState({ _hydrated: true });
});
afterEach(cleanup);

function mount(entryKey: string, openAppOrFocus: (path: string, name: string) => void, launchAppPath?: string) {
  return renderHook(() => useDesktopChatStartup({
    entryKey, settled: true, navigationChangedRef: { current: false }, launchAppPath,
    apps: [{ name: "Notes", path: "apps/notes/index.html" }], dockXOffset: 0, focusCanvasWindow: vi.fn(), openAppOrFocus,
  }));
}

describe("startup across a view switch", () => {
  it("opens Chat once per entry, not again on remount", () => {
    const first = vi.fn();
    mount("chat-once", first).unmount();
    expect(first).toHaveBeenCalledWith("__chat__", "Chat");
    const second = vi.fn();
    mount("chat-once", second);
    expect(second).not.toHaveBeenCalled();
  });

  it("consumes a launch link once per entry", () => {
    const first = vi.fn();
    mount("launch-once", first, "apps/notes/index.html").unmount();
    expect(first).toHaveBeenCalledWith("apps/notes/index.html", "Notes");
    const second = vi.fn();
    mount("launch-once", second, "apps/notes/index.html");
    expect(second).not.toHaveBeenCalled();
  });
});
