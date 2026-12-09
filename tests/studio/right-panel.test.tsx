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

function Boom(): React.ReactElement { throw new Error("tab exploded"); }

describe("RightPanelHost", () => {
  it("a throwing tab is caught by its own boundary while other tabs keep working", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    registerRightPanelTab({ id: "files", label: "Files", icon: Folder, order: 1, component: Boom });
    registerRightPanelTab({ id: "search", label: "Search", icon: Search, order: 2, component: () => <p>search results</p> });
    const onError = vi.fn();
    const { rerender } = render(<RightPanelHost tabId="files" onTabChange={vi.fn()} width={300} isFlagOn={on} onTabError={onError} />);
    expect(screen.getByRole("alert")).toHaveTextContent("couldn't load");
    expect(onError).toHaveBeenCalledWith("right-panel:files", "Error");
    rerender(<RightPanelHost tabId="search" onTabChange={vi.fn()} width={300} isFlagOn={on} />);
    expect(screen.getByText("search results")).toBeInTheDocument();
  });

  it("shows an empty state when nothing is registered", () => {
    render(<RightPanelHost tabId={null} onTabChange={vi.fn()} width={300} isFlagOn={on} />);
    expect(screen.getByText("Nothing here yet")).toBeInTheDocument();
  });

  it("clamps widths to 240–560 and commits once on release", () => {
    expect(clampRightPanelWidth(100)).toBe(240);
    expect(clampRightPanelWidth(900)).toBe(560);
    const onWidthChange = vi.fn();
    render(<RightPanelHost tabId={null} onTabChange={vi.fn()} width={300} onWidthChange={onWidthChange} isFlagOn={on} />);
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
});
