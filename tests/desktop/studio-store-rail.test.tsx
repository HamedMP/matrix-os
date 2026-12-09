// @vitest-environment jsdom
// Outcome (D68, WS-8 consumer): on Electron Desktop, opening the Matrix Store from ⌘K selects the
// Apps rail and shows the Apps pane (Figma 79.1 left column) beside the Store tab; the owner can then
// pick another rail and it stays picked.
// Faults detected: the Store tab leaving the Computers pane in the sidebar; the rail snapping back to
// Apps on every render after the owner chose Studio.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Desktop flags are read when the module loads: the Store's flag must be on before anything imports it.
vi.hoisted(() => { vi.stubEnv("VITE_MATRIX_FLAGS", "studio_v2,studio_v2_shell,studio_v2_store"); });
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
vi.mock("@desktop/renderer/src/features/mission-control/TabContent", () => ({
  TabPane: ({ tab }: { tab: { title: string } }) => <div data-testid="pane">{tab.title}</div>,
  TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

import { registerStudioBuiltins, studioCommands, studioHost } from "@matrix-os/ui/studio";
import { registerStoreAppsPane, registerStoreStudioSurfaces } from "@matrix-os/ui/store";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  useTabs.setState({ tabs: [], activeTabId: null });
});
afterEach(() => { cleanup(); });

describe("Electron Studio: the Matrix Store's home rail", () => {
  it("opening the Matrix Store selects Apps with the Apps pane; picking Studio afterwards is kept", async () => {
    registerStudioBuiltins();
    registerStoreStudioSurfaces(studioHost.host, () => <div>store tab</div>);
    const undoPane = registerStoreAppsPane(studioHost.host, { useApps: () => ({ status: "ready", items: [] }), useStoreOpen: () => true, openApp: vi.fn() });
    const unbind = bindDesktopStudioHost();
    try {
      const { rerender } = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      expect(screen.getByRole("listbox", { name: "Computers" })).toBeInTheDocument();
      act(() => { studioCommands.get("store-open")!.run(); });
      expect(await screen.findByRole("searchbox", { name: "Search apps" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Apps" })).toHaveAttribute("aria-current", "page");
      expect(screen.getByRole("treeitem", { name: "Matrix Store" })).toHaveAttribute("aria-selected", "true");
      fireEvent.click(screen.getByRole("button", { name: /^Studio/ }));
      rerender(<DesktopStudioRoot onViewChange={vi.fn()} />);
      expect(screen.getByRole("listbox", { name: "Computers" })).toBeInTheDocument();
      expect(screen.queryByRole("searchbox", { name: "Search apps" })).toBeNull();
    } finally {
      unbind();
      undoPane();
    }
  });
});
