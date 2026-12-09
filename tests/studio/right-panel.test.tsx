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

  // Fault (Figma 83.7): no way to close the panel from its strip, or the Changes count never shows.
  it("closes from the strip's X and shows a tab's count after its label", () => {
    registerRightPanelTab({ id: "changes", label: "Changes", icon: Folder, order: 1, component: () => <p>changes</p>, useCount: (c) => (c.computerId === "local" ? 3 : null) });
    registerRightPanelTab({ id: "search", label: "Search", icon: Search, order: 2, component: () => <p>search</p> });
    const onClose = vi.fn();
    render(<RightPanelHost tabId="changes" onTabChange={vi.fn()} width={380} isFlagOn={on} context={context} onClose={onClose} />);
    const changes = screen.getByRole("tab", { name: "Changes" });
    expect(changes).toHaveTextContent("Changes3");
    expect(screen.getByRole("tab", { name: "Search" })).toHaveTextContent(/^Search$/);
    fireEvent.click(screen.getByRole("button", { name: "Close right panel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("opens at Figma's 380 px by default", async () => {
    const { STUDIO_RIGHT_PANEL_WIDTH } = await import("@matrix-os/contracts/studio");
    expect(STUDIO_RIGHT_PANEL_WIDTH.default).toBe(380);
  });
});
