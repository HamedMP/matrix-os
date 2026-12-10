// @vitest-environment jsdom
// Figma 19.5: in the Studio Terminal tab, right-click in a terminal opens the pane menu (Split right, Split down,
// Rename pane, Clear scrollback, Close pane); outside Studio the terminal keeps its own Copy / Paste menu.
// Fault detected: TerminalPane's capture-phase right-click handler showing Copy / Paste / Select All in Studio.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const REF_KEY = `tws_${"a".repeat(32)}:tt_${"b".repeat(32)}`;

const stubTerminal = vi.hoisted(() => ({
  element: null as HTMLElement | null, focus: vi.fn(), write: vi.fn(), refresh: vi.fn(), dispose: vi.fn(), cols: 80, rows: 24,
  options: {} as Record<string, unknown>,
  onData: vi.fn(() => ({ dispose: vi.fn() })), onBinary: vi.fn(() => ({ dispose: vi.fn() })), onResize: vi.fn(() => ({ dispose: vi.fn() })), onBell: vi.fn(() => ({ dispose: vi.fn() })),
  attachCustomKeyEventHandler: vi.fn(), clearSelection: vi.fn(), getSelection: vi.fn(() => ""),
}));
const stubWs = vi.hoisted(() => ({ readyState: 1, send: vi.fn(), close: vi.fn(), onopen: null, onmessage: null, onclose: null, onerror: null }));

vi.mock("../../shell/src/components/terminal/terminal-cache.js", () => ({ cacheTerminal: vi.fn(), takeCached: vi.fn(() => null), removeCached: vi.fn(), hasCached: vi.fn(() => false) }));
vi.mock("../../shell/src/components/terminal/terminal-restore.js", () => ({
  getCachedTerminalRestorePlan: vi.fn(() => ({
    cached: { terminal: stubTerminal, fitAddon: { fit: vi.fn() }, webglAddon: null, searchAddon: null, ws: stubWs, lastSeq: 0, hasReplayCursor: false, sessionId: REF_KEY },
    reuseTerminal: true, reuseSocket: true, sessionId: REF_KEY, lastSeq: 0, hasReplayCursor: false,
  })),
  discardStaleCachedTerminal: vi.fn(), closeStaleCachedSocket: vi.fn(),
}));
vi.mock("../../shell/src/components/terminal/terminal-appearance.js", () => ({ applyTerminalAppearance: vi.fn() }));
vi.mock("@/stores/terminal-settings", () => {
  const state = { themeId: "system", account: null, setAccount: () => undefined, fontSize: 13, fontFamily: "JetBrains Mono", ligatures: true, cursorStyle: "block", smoothScroll: false, cursorBlink: true };
  return { useTerminalSettings: (selector: (value: typeof state) => unknown) => selector(state) };
});
vi.mock("@/lib/websocket-auth", () => ({ buildAuthenticatedWebSocketUrl: vi.fn(async () => "ws://gateway.test/ws/terminal/tab"), getWebSocketAuthToken: vi.fn(async () => "t") }));

import { PaneGrid } from "../../shell/src/components/terminal/PaneGrid.js";
import { StudioPaneChromeContext } from "../../shell/src/components/terminal/studio-pane-chrome.js";

const theme = { mode: "light", colors: { background: "#fff", foreground: "#111", primary: "#33aaff" }, fonts: {} } as never;
const chrome = { computer: { name: "Main computer", kind: "matrix" as const, connection: "connected" as const }, titleOf: () => "warm-tide", rename: vi.fn() };
const tree = { type: "pane" as const, id: "p1", cwd: "projects", sessionId: REF_KEY };

beforeEach(() => {
  stubTerminal.element = document.createElement("div");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ preferences: {} }))));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("right-click in a terminal", () => {
  it("in Studio opens the Figma pane menu, without Copy / Paste", async () => {
    const { container } = render(<StudioPaneChromeContext.Provider value={chrome}><PaneGrid paneTree={tree} theme={theme} focusedPaneId="p1" /></StudioPaneChromeContext.Provider>);
    await waitFor(() => expect(stubTerminal.attachCustomKeyEventHandler).toHaveBeenCalled());
    fireEvent.contextMenu(container.querySelector("[data-terminal-viewport]")!, { clientX: 120, clientY: 80 });
    const menu = await screen.findByRole("menu");
    for (const name of [/Split right/, /Split down/, /Rename pane/, /Clear scrollback/, /Close pane/]) expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
    expect(menu).not.toHaveTextContent("Paste");
  });

  it("outside Studio keeps the terminal's own Copy / Paste menu", async () => {
    const { container } = render(<PaneGrid paneTree={tree} theme={theme} focusedPaneId="p1" />);
    await waitFor(() => expect(stubTerminal.attachCustomKeyEventHandler).toHaveBeenCalled());
    fireEvent.contextMenu(container.querySelector("[data-terminal-viewport]")!, { clientX: 120, clientY: 80 });
    expect(screen.getByRole("menuitem", { name: "Paste" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Split right/ })).toBeNull();
  });

  it("renders a pane's saved look and resets it via the hosted menu without closing its attachment", async () => {
    const onSelect = vi.fn();
    const mount = (overrideId: string | null) => (
      <StudioPaneChromeContext.Provider value={{
        ...chrome,
        themeOf: (sessionId?: string) => sessionId === REF_KEY ? { overrideId, onSelect } : undefined,
      }}>
        <PaneGrid paneTree={tree} theme={theme} focusedPaneId="p1" />
      </StudioPaneChromeContext.Provider>
    );
    const { container, rerender } = render(mount("paper"));
    const viewport = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
    expect(viewport.style.backgroundColor).toBe("rgb(244, 239, 228)");
    await waitFor(() => expect(stubTerminal.attachCustomKeyEventHandler).toHaveBeenCalled());
    const closed = stubWs.close.mock.calls.length;
    fireEvent.contextMenu(viewport, { clientX: 120, clientY: 80 });
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Theme" }), { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Use default/ }));
    expect(onSelect).toHaveBeenCalledWith(null);
    rerender(mount(null));
    expect(container.querySelector("[data-terminal-viewport]")).toBe(viewport);
    expect(viewport.style.backgroundColor).not.toBe("rgb(244, 239, 228)");
    expect(stubWs.close.mock.calls).toHaveLength(closed);
  });
});
