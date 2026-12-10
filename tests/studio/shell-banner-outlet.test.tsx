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

  // WS-16 (requests/ws16-ws3-growth-banner-host.md, 81.4/81.5/81.8): a stateful banner's eligibility and its view
  // must read the same owner state from one subscription. Faults detected: the hook run for a banner the chain never
  // reached (a second fetch), a null answer blocking lower banners, the view's own dismiss not handing over.
  it("a stateful banner renders the element its one hook returns; null hands over; a lower hook is not run", () => {
    const owner = create<{ celebration: string | null }>(() => ({ celebration: "First agent finished" }));
    const lower = vi.fn(() => <div>Lower stateful</div>);
    registerShellBanner({
      id: "activation", priority: 30,
      useContent: () => {
        const celebration = owner((s) => s.celebration);
        return celebration ? <button type="button" onClick={() => owner.setState({ celebration: null })}>{`${celebration} · Dismiss`}</button> : null;
      },
    });
    registerShellBanner({ id: "stateful-lower", priority: 20, useContent: lower });
    register();
    visibility.setState({ firstRun: false });
    render(<ShellBannerOutlet isFlagOn={() => true} />);
    expect(screen.getByRole("button", { name: "First agent finished · Dismiss" })).toBeInTheDocument();
    expect(lower).not.toHaveBeenCalled();
    act(() => { screen.getByRole("button", { name: "First agent finished · Dismiss" }).click(); });
    expect(screen.getByText("Lower stateful")).toBeInTheDocument();
    expect(screen.queryByText("Credit banner")).toBeNull();
  });

  it("a stateful banner that answers null lets a lower visible banner win", () => {
    registerShellBanner({ id: "quiet", priority: 90, useContent: () => null });
    register();
    render(<ShellBannerOutlet isFlagOn={() => true} />);
    expect(screen.getByText("First agent banner")).toBeInTheDocument();
  });

  // ui-review (reviews/ui-ws16-b2b73311fc.md): each banner's hooks live in its own keyed link, so a flag flipping
  // while mounted changes which links exist, never the hook order inside one. Fault: a hooks-order crash on flip.
  it("a flag flipping while mounted swaps stateful banners without a hooks error", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const flags = create<{ top: boolean }>(() => ({ top: true }));
    const counter = create<{ n: number }>(() => ({ n: 1 }));
    registerShellBanner({ id: "top", priority: 50, flag: "top", useContent: () => { const n = counter((s) => s.n); const [label] = React.useState("Top"); return <div>{`${label} ${n}`}</div>; } });
    registerShellBanner({ id: "below", priority: 40, useContent: () => { const [label] = React.useState("Below"); React.useEffect(() => undefined, []); return <div>{label}</div>; } });
    function Host() {
      const top = flags((s) => s.top);
      return <ShellBannerOutlet isFlagOn={(flag) => flag !== "top" || top} />;
    }
    render(<Host />);
    expect(screen.getByText("Top 1")).toBeInTheDocument();
    act(() => { flags.setState({ top: false }); });
    expect(screen.getByText("Below")).toBeInTheDocument();
    act(() => { flags.setState({ top: true }); counter.setState({ n: 2 }); });
    expect(screen.getByText("Top 2")).toBeInTheDocument();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  // ui-review: a higher banner appearing while a lower stateful banner is mounted, then disappearing. One banner
  // shows at a time, so the lower link unmounts while the higher wins and subscribes again when it hands back.
  // Fault: a hooks error, both showing, or the lower banner never coming back.
  it("a higher banner appearing and disappearing hands the slot back to a mounted lower stateful banner", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const owner = create<{ celebration: boolean }>(() => ({ celebration: false }));
    const subscriptions = { lower: 0 };
    registerShellBanner({ id: "high", priority: 50, useContent: () => (owner((s) => s.celebration) ? <div>Celebration</div> : null) });
    registerShellBanner({
      id: "low", priority: 40,
      useContent: () => {
        React.useEffect(() => { subscriptions.lower += 1; }, []);
        return <div>First agent card</div>;
      },
    });
    render(<ShellBannerOutlet isFlagOn={() => true} />);
    expect(screen.getByText("First agent card")).toBeInTheDocument();
    expect(subscriptions.lower).toBe(1);
    act(() => { owner.setState({ celebration: true }); });
    expect(screen.getByText("Celebration")).toBeInTheDocument();
    expect(screen.queryByText("First agent card")).toBeNull();
    act(() => { owner.setState({ celebration: false }); });
    expect(screen.getByText("First agent card")).toBeInTheDocument();
    expect(subscriptions.lower).toBe(2);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
