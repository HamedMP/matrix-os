// @vitest-environment jsdom
// Outcome (requests/ws16-ws3-growth-banner-host.md, Figma 81.4/81.5/81.8): a registered shell banner shows in
// signed-in Studio when its flag is on and it says it is visible; with several, only the highest priority one
// shows, and when it hides the next takes its place. A failing banner never blanks Studio.
// Faults detected: registered banners never rendered (no host outlet), two banners stacked, a flag-off banner
// shown, a crash in one banner taking down the shell.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { registerShellBanner, ShellBannerOutlet, shellBanners } from "@matrix-os/ui/studio";

const visibility = create<{ credit: boolean; firstRun: boolean }>(() => ({ credit: true, firstRun: true }));

afterEach(() => {
  cleanup();
  shellBanners.clear();
  visibility.setState({ credit: true, firstRun: true });
});

function register() {
  registerShellBanner({ id: "credit", priority: 10, useVisible: () => visibility((s) => s.credit), component: () => <div>Credit banner</div> });
  registerShellBanner({ id: "first-run", priority: 50, flag: "growth", useVisible: () => visibility((s) => s.firstRun), component: () => <div>First agent banner</div> });
}

describe("ShellBannerOutlet", () => {
  it("shows only the highest-priority visible banner, and the next when it hides", () => {
    register();
    render(<ShellBannerOutlet isFlagOn={() => true} />);
    expect(screen.getByText("First agent banner")).toBeInTheDocument();
    expect(screen.queryByText("Credit banner")).toBeNull();
    act(() => visibility.setState({ firstRun: false }));
    expect(screen.getByText("Credit banner")).toBeInTheDocument();
    expect(screen.queryByText("First agent banner")).toBeNull();
  });

  it("skips a banner whose flag is off", () => {
    register();
    render(<ShellBannerOutlet isFlagOn={(flag) => flag !== "growth"} />);
    expect(screen.getByText("Credit banner")).toBeInTheDocument();
    expect(screen.queryByText("First agent banner")).toBeNull();
  });

  it("renders nothing when no banner is visible", () => {
    register();
    visibility.setState({ credit: false, firstRun: false });
    const { container } = render(<ShellBannerOutlet isFlagOn={() => true} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("a banner that throws does not take down the outlet", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    registerShellBanner({ id: "broken", priority: 99, useVisible: () => true, component: () => { throw new Error("boom"); } });
    render(<div><ShellBannerOutlet isFlagOn={() => true} /><span>Studio still here</span></div>);
    expect(screen.getByText("Studio still here")).toBeInTheDocument();
    error.mockRestore();
  });
});
