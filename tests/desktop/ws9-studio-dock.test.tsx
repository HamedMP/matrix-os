// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import StudioDock, { type StudioDockPin } from "@desktop/renderer/src/features/desktop-shell/StudioDock";
import type { DesktopSurface } from "@desktop/renderer/src/stores/desktop-surfaces";
import type { Tab } from "@desktop/renderer/src/stores/tabs";

afterEach(cleanup);

/**
 * Visual QA P1 (bugs/visual-desktop-windows-and-dock.md, Figma 8.3 3063:19356): Electron's dock
 * pinned only Launcher and Files. The Studio dock pins Launcher, Chat, Terminal, Files and Browser,
 * then a separator, the other running apps, and Settings, with a running dot under open apps.
 */
function pins(open: Record<string, () => void>): { leading: StudioDockPin[]; trailing: StudioDockPin[] } {
  const pin = (id: string, title: string, kind: StudioDockPin["kind"], surface: StudioDockPin["surface"]): StudioDockPin => ({
    id, title, kind, surface, open: open[id] ?? vi.fn(),
  });
  return {
    leading: [
      pin("work", "Chat", "chat", { kind: "work", title: "Chat" }),
      pin("terminal", "Terminal", "terminal", { kind: "terminal", title: "Terminal" }),
      pin("files", "Files", "files", { kind: "files", title: "Files" }),
      pin("browser", "Browser", "browser", { kind: "app", title: "Browser", slug: "browser-lab", appIdentity: "matrix-browser" }),
    ],
    trailing: [pin("settings", "Settings", "settings", { kind: "settings", title: "Settings" })],
  };
}

function surface(tabId: string, mode: DesktopSurface["mode"] = "window"): DesktopSurface {
  return { tabId, mode, restoreMode: "window", bounds: { x: 0, y: 0, width: 800, height: 600 }, zIndex: 1 };
}

function renderDock(tabs: Tab[], surfaces: Record<string, DesktopSurface>, activeTabId: string | null, opts: {
  open?: Record<string, () => void>;
  onActivate?: (tabId: string) => void;
  onOpenApps?: () => void;
} = {}) {
  const { leading, trailing } = pins(opts.open ?? {});
  return render(<StudioDock
    tabs={tabs}
    surfaces={surfaces}
    activeTabId={activeTabId}
    leading={leading}
    trailing={trailing}
    launcherOpen={false}
    onOpenApps={opts.onOpenApps ?? vi.fn()}
    onActivate={opts.onActivate ?? vi.fn()}
  />);
}

describe("Studio dock (Figma 8.3)", () => {
  it("pins Launcher, Chat, Terminal, Files, Browser, a separator, then Settings, with no app running", () => {
    renderDock([], {}, null);
    const dock = screen.getByRole("navigation", { name: "Running apps" });
    const titles = [...dock.querySelectorAll("button")].map((button) => button.getAttribute("title"));
    expect(titles).toEqual(["App Launcher", "Chat", "Terminal", "Files", "Browser", "Settings"]);
    expect(dock.querySelectorAll("[data-studio-dock-separator]")).toHaveLength(1);
    expect(dock.querySelectorAll("[data-taskbar-running-indicator]")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Open Chat" })).toBeTruthy();
  });

  it("uses the Studio float surface, 18 px radius and Figma spacing", () => {
    renderDock([], {}, null);
    const dock = screen.getByRole("navigation", { name: "Running apps" });
    expect(dock.style.borderRadius).toBe("18px");
    expect(dock.style.padding).toBe("6px 8px 3px");
    expect(dock.style.gap).toBe("8px");
    expect(dock.style.background).toBe("var(--studio-surface-raised, var(--bg-raised))");
    expect(dock.style.border).toBe("1px solid var(--studio-border-default, var(--border-default))");
    expect(dock.style.boxShadow).toContain("--studio-shadow-float");
  });

  it("opens a pinned app that is not running, and focuses or restores it when it is", () => {
    const openTerminal = vi.fn();
    const onActivate = vi.fn();
    const tabs = [
      { id: "chat-1", kind: "work", title: "Flaky reconnect test" },
      { id: "files-1", kind: "files", title: "Files" },
    ] as Tab[];
    renderDock(tabs, { "chat-1": surface("chat-1"), "files-1": surface("files-1", "minimized") }, "chat-1", {
      open: { terminal: openTerminal },
      onActivate,
    });

    fireEvent.click(screen.getByRole("button", { name: "Open Terminal" }));
    expect(openTerminal).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Focus Chat" }));
    expect(onActivate).toHaveBeenCalledWith("chat-1");
    fireEvent.click(screen.getByRole("button", { name: "Restore Files" }));
    expect(onActivate).toHaveBeenCalledWith("files-1");

    const running = screen.getAllByRole("button").filter((button) => button.parentElement?.querySelector("[data-taskbar-running-indicator]"));
    expect(running.map((button) => button.getAttribute("title"))).toEqual(["Chat", "Files"]);
  });

  it("shows other running apps between the separator and Settings, and never duplicates a pinned app", () => {
    const onActivate = vi.fn();
    const tabs = [
      { id: "notes-1", kind: "notes", title: "Notes" },
      { id: "term-1", kind: "terminal", title: "fix-ci" },
      { id: "term-2", kind: "terminal", title: "deploy" },
      { id: "browser-1", kind: "app", slug: "browser-lab", appIdentity: "matrix-browser", title: "Browser" },
    ] as Tab[];
    const surfaces = Object.fromEntries(tabs.map((tab) => [tab.id, surface(tab.id)]));
    renderDock(tabs, surfaces, "term-2", { onActivate });

    const dock = screen.getByRole("navigation", { name: "Running apps" });
    const titles = [...dock.querySelectorAll("button")].map((button) => button.getAttribute("title"));
    expect(titles).toEqual(["App Launcher", "Chat", "Terminal", "Files", "Browser", "Notes", "Settings"]);
    const separator = dock.querySelector("[data-studio-dock-separator]")!;
    const notes = within(dock).getByRole("button", { name: "Focus Notes" });
    expect(separator.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // With two Terminal windows, the pinned Terminal goes to the active one.
    fireEvent.click(screen.getByRole("button", { name: "Focus Terminal" }));
    expect(onActivate).toHaveBeenLastCalledWith("term-2");
    fireEvent.click(screen.getByRole("button", { name: "Focus Browser" }));
    expect(onActivate).toHaveBeenLastCalledWith("browser-1");
  });

  it("ignores closed surfaces and keeps the Launcher toggle", () => {
    const onOpenApps = vi.fn();
    const tabs = [{ id: "files-1", kind: "files", title: "Files" }] as Tab[];
    renderDock(tabs, { "files-1": surface("files-1", "closed") }, null, { onOpenApps });
    expect(screen.getByRole("button", { name: "Open Files" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open App Launcher" }));
    expect(onOpenApps).toHaveBeenCalledOnce();
  });
});
