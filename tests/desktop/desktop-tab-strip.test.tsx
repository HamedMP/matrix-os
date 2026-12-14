// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DesktopTabStrip from "../../desktop/src/renderer/src/features/desktop-shell/DesktopTabStrip";
import type { DesktopSurface } from "../../desktop/src/renderer/src/stores/desktop-surfaces";
import type { Tab } from "../../desktop/src/renderer/src/stores/tabs";

const browser: Tab = { id: "browser", kind: "browser", title: "Browser", closable: true };
const files: Tab = { id: "files", kind: "files", title: "Files", closable: true };
const settings: Tab = { id: "settings", kind: "settings", title: "Settings", closable: true };

function surface(tab: Tab, mode: "tab" | "window"): DesktopSurface {
  return { tabId: tab.id, mode, restoreMode: mode, bounds: { x: 0, y: 0, width: 800, height: 600 }, zIndex: 1 };
}

function renderStrip() {
  const actions = { onActivate: vi.fn(), onRestore: vi.fn(), onClose: vi.fn() };
  render(<DesktopTabStrip tabs={[browser, files, settings]} activeTabId={browser.id} workspaceView="tabs"
    surfaces={{ browser: surface(browser, "tab"), files: surface(files, "tab"), settings: surface(settings, "window") }}
    onShowDesktop={vi.fn()} onToggleSidebar={vi.fn()} sidebarOpen={false} {...actions} />);
  return actions;
}

afterEach(cleanup);

describe("DesktopTabStrip", () => {
  it("keeps the workspace tab row draggable and each tab button clickable", () => {
    renderStrip();

    const tablist = screen.getByRole("tablist", { name: "Workspace tabs" });
    expect(tablist.classList.contains("titlebar-drag")).toBe(true);
    expect(tablist.classList.contains("no-drag")).toBe(false);
    const tabs = within(tablist);
    for (const name of ["Sidebar", "Desktop", "Browser", "Files"]) {
      const button = tabs.getByRole("tab", { name });
      expect(button.tagName).toBe("BUTTON");
      expect(button.classList.contains("no-drag")).toBe(true);
    }
  });

  it("keeps the non-interactive body of a full workspace tab draggable", () => {
    const { onRestore, onActivate, onClose } = renderStrip();

    const browserTab = screen.getByRole("tab", { name: "Browser" });
    const tabBody = browserTab.closest("[data-desktop-tab]");
    expect(tabBody?.classList.contains("titlebar-drag")).toBe(true);
    expect(tabBody?.classList.contains("no-drag")).toBe(false);
    const restore = screen.getByRole("button", { name: "Restore Browser as window" });
    expect(restore.classList.contains("no-drag")).toBe(true);
    fireEvent.click(restore);
    expect(onRestore).toHaveBeenCalledExactlyOnceWith(browser.id);
    expect(onActivate).not.toHaveBeenCalled();
    const close = screen.getByRole("button", { name: "Close Browser" });
    expect(close.classList.contains("no-drag")).toBe(true);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledExactlyOnceWith(browser);
    expect(screen.queryByRole("button", { name: "Minimize Browser tab" })).toBeNull();
  });

  // The view switch dropped its tab borders when it became part of the fixed controls, covered by the native titlebar grouping test in navigation-header.test.tsx.
  it("gives each open app tab a left border and only the final visible tab a right border", () => {
    renderStrip();

    const sidebar = screen.getByRole("tab", { name: "Sidebar" });
    const first = screen.getByRole("tab", { name: "Browser" }).closest<HTMLElement>("[data-desktop-tab]");
    const last = screen.getByRole("tab", { name: "Files" }).closest<HTMLElement>("[data-desktop-tab]");
    const border = "1px solid var(--border-default, var(--border, #F3F2F2))";
    expect(sidebar.style.borderLeft).toBe(border);
    expect(sidebar.style.borderRight).toBe("");
    expect(first?.style.borderLeft).toBe(border);
    expect(first?.style.borderRight).toBe("");
    expect(last?.style.borderLeft).toBe(border);
    expect(last?.style.borderRight).toBe(border);
    expect(screen.queryByRole("tab", { name: "Settings" })).toBeNull();
  });
});
