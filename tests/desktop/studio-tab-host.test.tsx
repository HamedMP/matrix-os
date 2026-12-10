// @vitest-environment jsdom
// Outcome: a page another workstream registers with registerTabSurface opens as an Electron tab, shows
// its own icon, and its commands appear in ⌘K, with no edits to Electron's tab files.
// Faults detected: host.openTab not reaching the tabs store, a second tab for the same ref, the pane
// falling through to nothing, flag-off surfaces rendering, registered commands missing from the palette.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Command } from "cmdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { vi.stubEnv("VITE_MATRIX_FLAGS", "studio_v2,studio_v2_shell"); });
import { Brain } from "lucide-react";
import { registerStudioCommand, registerTabSurface, StudioPageBackContext, studioCommands, studioHost, tabSurfaces, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { StudioSurfacePane } from "@desktop/renderer/src/features/studio/StudioSurfacePane";
import { StudioPaletteGroup } from "@desktop/renderer/src/features/studio/StudioPaletteGroup";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import SurfaceIcon from "@desktop/renderer/src/features/desktop-shell/SurfaceIcon";

let academyEnabled = true;
vi.mock("@desktop/renderer/src/features/studio/use-desktop-studio-flags", async (importOriginal) => ({
  ...await importOriginal<typeof import("@desktop/renderer/src/features/studio/use-desktop-studio-flags")>(),
  useDesktopFlagLookup: () => (flag: string) => flag === "studio_v2_academy" && academyEnabled,
}));

function BrainPage({ tabRef, active }: TabSurfaceProps) {
  return <div>{`brain ${tabRef.kind === "builtin" ? tabRef.path : ""} ${active ? "active" : "idle"}`}</div>;
}

let unbind: () => void = () => undefined;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  useTabs.setState({ tabs: [], activeTabId: null });
  academyEnabled = true;
  useDesktopStudioGate.setState({ shell: true });
  unbind = bindDesktopStudioHost();
});
afterEach(() => {
  unbind();
  cleanup();
  tabSurfaces.clear();
  studioCommands.clear();
});

describe("Electron Studio tab host", () => {
  it("host.openTab opens one studio tab per ref and renders the registered surface", () => {
    registerTabSurface({ id: "brain", kind: "builtin", path: "__brain__", title: "Brain", icon: Brain, component: BrainPage });
    const ref = { kind: "builtin" as const, computerId: "local", path: "__brain__" };
    studioHost.host.openTab(ref);
    studioHost.host.openTab(ref);
    const { tabs, activeTabId } = useTabs.getState();
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ kind: "studio", title: "Brain", studioRef: ref });
    render(<StudioSurfacePane tabId={activeTabId!} studioRef={tabs[0]!.studioRef!} active />);
    expect(screen.getByText("brain __brain__ active")).toBeInTheDocument();
  });

  // Fault: each pane subscribed to PostHog itself; with several tabs the oldest lost its subscription and
  // kept showing after the flag went off (Greptile #4103). Panes now read one shared gate.
  it("every mounted pane follows the shared gate when the flag turns off", () => {
    registerTabSurface({ id: "brain", kind: "builtin", path: "__brain__", title: "Brain", icon: Brain, component: BrainPage });
    const ref = { kind: "builtin" as const, computerId: "local", path: "__brain__" };
    render(<>{[1, 2, 3, 4].map((n) => <StudioSurfacePane key={n} tabId={`t${n}`} studioRef={ref} active={false} />)}</>);
    expect(screen.getAllByText("brain __brain__ idle")).toHaveLength(4);
    act(() => { useDesktopStudioGate.setState({ shell: false }); });
    expect(screen.queryAllByText("brain __brain__ idle")).toHaveLength(0);
    expect(screen.getAllByText("This page isn't available")).toHaveLength(4);
  });

  it("shows a designed state, not a blank pane, for a surface nobody registered", () => {
    render(<StudioSurfacePane tabId="t" studioRef={{ kind: "builtin", computerId: "local", path: "__missing__" }} active />);
    expect(screen.getByText("This page isn't available")).toBeInTheDocument();
  });

  it("keeps Back to app when an active full-page surface is turned off", () => {
    registerTabSurface({ id: "academy", kind: "builtin", path: "__academy__", flag: "studio_v2_academy", page: true, component: () => <div>Academy</div> });
    const ref = { kind: "builtin" as const, computerId: "local", path: "__academy__" };
    const back = vi.fn();
    const page = () => <StudioPageBackContext.Provider value={back}><StudioSurfacePane tabId="academy" studioRef={ref} active /></StudioPageBackContext.Provider>;
    const view = render(page());
    expect(screen.getByText("Academy")).toBeInTheDocument();
    academyEnabled = false;
    view.rerender(page());
    expect(screen.getByText("This page isn't available")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
    expect(back).toHaveBeenCalledOnce();
  });

  it("SurfaceIcon draws the surface's registered icon", () => {
    registerTabSurface({ id: "brain", kind: "builtin", path: "__brain__", icon: Brain, component: BrainPage });
    const { container } = render(<SurfaceIcon tab={{ kind: "studio", title: "Brain", studioRef: { kind: "builtin", computerId: "local", path: "__brain__" } }} />);
    expect(container.querySelector("svg.lucide-brain")).not.toBeNull();
  });

  it("lists registered commands in the palette and runs them", () => {
    const run = vi.fn();
    registerStudioCommand({ id: "brain.open", title: "Open Brain", group: "Brain", run });
    render(<Command><Command.List><StudioPaletteGroup run={(fn) => fn()} /></Command.List></Command>);
    fireEvent.click(screen.getByText("Open Brain"));
    expect(run).toHaveBeenCalledOnce();
  });
});
