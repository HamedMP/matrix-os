// @vitest-environment jsdom
// Outcome: the right panel shows registered tabs, survives a throwing tab, and resizes within 240–560
// without reflowing the tabs mid-drag. Faults detected: one broken tab blanking the panel, widths outside
// the clamp, width committed on every pointer move (layout shift / prefs churn).
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Folder, Search } from "lucide-react";
import { registerRightPanelTab, rightPanelTabs, RightPanelHost, clampRightPanelWidth } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); rightPanelTabs.clear(); });
const on = () => true;
const context = { computerId: "local", projectPath: null, activeTab: null, openFile: vi.fn() };

function Boom(): React.ReactElement { throw new Error("tab exploded"); }

describe("RightPanelHost", () => {
  it("a throwing tab is caught by its own boundary while other tabs keep working", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    registerRightPanelTab({ id: "files", label: "Files", icon: Folder, order: 1, component: Boom });
    registerRightPanelTab({ id: "search", label: "Search", icon: Search, order: 2, component: () => <p>search results</p> });
    const onError = vi.fn();
    const { rerender } = render(<RightPanelHost tabId="files" onTabChange={vi.fn()} width={300} isFlagOn={on} context={context} onTabError={onError} />);
    expect(screen.getByRole("alert")).toHaveTextContent("couldn't load");
    expect(onError).toHaveBeenCalledWith("right-panel:files", "Error");
    rerender(<RightPanelHost tabId="search" onTabChange={vi.fn()} width={300} isFlagOn={on} context={context} />);
    expect(screen.getByText("search results")).toBeInTheDocument();
  });

  it("passes the active context to the registered tab, and it updates", () => {
    registerRightPanelTab({ id: "files", label: "Files", icon: Folder, component: ({ context: c }) => <button type="button" onClick={() => c.openFile("src/a.ts", { line: 3 })}>{`files on ${c.computerId}`}</button> });
    const openFile = vi.fn();
    const { rerender } = render(<RightPanelHost tabId="files" onTabChange={vi.fn()} width={300} isFlagOn={on} context={{ ...context, openFile }} />);
    fireEvent.click(screen.getByRole("button", { name: "files on local" }));
    expect(openFile).toHaveBeenCalledWith("src/a.ts", { line: 3 });
    rerender(<RightPanelHost tabId="files" onTabChange={vi.fn()} width={300} isFlagOn={on} context={{ ...context, computerId: "computer:main", openFile }} />);
    expect(screen.getByRole("button", { name: "files on computer:main" })).toBeInTheDocument();
  });

  it("shows an empty state when nothing is registered", () => {
    render(<RightPanelHost tabId={null} onTabChange={vi.fn()} width={300} isFlagOn={on} context={context} />);
    expect(screen.getByText("Nothing here yet")).toBeInTheDocument();
  });

  it("clamps widths to 240–560 and commits once on release", () => {
    expect(clampRightPanelWidth(100)).toBe(240);
    expect(clampRightPanelWidth(900)).toBe(560);
    const onWidthChange = vi.fn();
    render(<RightPanelHost tabId={null} onTabChange={vi.fn()} width={300} onWidthChange={onWidthChange} isFlagOn={on} context={context} />);
    const handle = screen.getByRole("separator", { name: "Resize right panel" });
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { clientX: 1000, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 900, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 100, pointerId: 1 });
    expect(onWidthChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { clientX: 100, pointerId: 1 });
    expect(onWidthChange).toHaveBeenCalledTimes(1);
    expect(onWidthChange).toHaveBeenCalledWith(560);
  });

  // Fault (t1jb on QA 3835b447f6, Figma 3b.14 over 83.7): six text tabs wrapped onto two lines. The strip is
  // icon tabs named by their label (tooltip + accessible name), 83.7's count stays as a badge, and it collapses.
  it("draws icon tabs named by their label, keeps the count as a badge, and collapses from the strip", () => {
    registerRightPanelTab({ id: "changes", label: "Changes", icon: Folder, order: 1, component: () => <p>changes</p>, useCount: (c) => (c.computerId === "local" ? 3 : null) });
    registerRightPanelTab({ id: "search", label: "Search", icon: Search, order: 2, component: () => <p>search</p> });
    const onClose = vi.fn();
    const onTabChange = vi.fn();
    render(<RightPanelHost tabId="changes" onTabChange={onTabChange} width={380} isFlagOn={on} context={context} onClose={onClose} />);
    const changes = screen.getByRole("tab", { name: "Changes" });
    expect(changes).toHaveAttribute("title", "Changes");
    expect(changes.querySelector("svg")).not.toBeNull();
    expect(changes).toHaveTextContent(/^3$/);
    const search = screen.getByRole("tab", { name: "Search" });
    expect(search).toHaveTextContent(/^$/);
    fireEvent.keyDown(changes, { key: "ArrowRight" });
    expect(onTabChange).toHaveBeenCalledWith("search");
    fireEvent.click(screen.getByRole("button", { name: "Collapse right panel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // Fault (t1jb on QA 3835b447f6): Files and Changes tied at order 20, so a fresh panel opened on Changes.
  it("the real tabs keep Figma's order, and a fresh panel opens on Files", async () => {
    const { createWs9RightPanelTabs } = await import("@matrix-os/ui/files/right-panel-tabs");
    const { registerBrowserRunsStudio } = await import("@matrix-os/ui/browser-runs");
    const ws9 = createWs9RightPanelTabs({ computerFor: () => null, browserPreview: {} as never });
    expect(ws9.map((tab) => [tab.id, tab.order])).toEqual([["files", 10], ["search", 30], ["browser-preview", 40]]);
    const undo = registerBrowserRunsStudio({ openTab: vi.fn(), openSettings: vi.fn() } as never);
    expect(rightPanelTabs.get("agent-browser")?.order).toBe(45);
    undo();
    // Changes registers at 20 (SOURCE_CONTROL_RIGHT_PANEL_ID); registered first here to prove order, not timing, wins.
    registerRightPanelTab({ id: "changes", label: "Changes", icon: Folder, order: 20, component: () => <p>changes</p> });
    for (const tab of ws9) registerRightPanelTab(tab);
    render(<RightPanelHost tabId={null} onTabChange={vi.fn()} width={380} isFlagOn={on} context={context} />);
    expect(screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual(["Files", "Changes", "Search", "Preview"]);
    expect(screen.getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");
  });

  it("opens at Figma's 380 px by default", async () => {
    const { STUDIO_RIGHT_PANEL_WIDTH } = await import("@matrix-os/contracts/studio");
    expect(STUDIO_RIGHT_PANEL_WIDTH.default).toBe(380);
  });
});
