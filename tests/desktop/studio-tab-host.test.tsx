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
import { registerRailItem, registerStudioCommand, registerTabSurface, studioCommands, studioHost, tabSurfaces, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { StudioSurfacePane } from "@desktop/renderer/src/features/studio/StudioSurfacePane";
import { StudioPaletteGroup } from "@desktop/renderer/src/features/studio/StudioPaletteGroup";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import SurfaceIcon from "@desktop/renderer/src/features/desktop-shell/SurfaceIcon";

function BrainPage({ tabRef, active }: TabSurfaceProps) {
  return <div>{`brain ${tabRef.kind === "builtin" ? tabRef.path : ""} ${active ? "active" : "idle"}`}</div>;
}

let unbind: () => void = () => undefined;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("operator", {
    on: vi.fn(() => () => undefined),
    invoke: vi.fn(async (channel: string) => {
      if (channel === "local-terminal:watch") return { status: "unavailable" };
      throw new Error(`Unexpected operator request: ${channel}`);
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
  useTabs.setState({ tabs: [], activeTabId: null });
  useDesktopStudioGate.setState({ shell: true });
  unbind = bindDesktopStudioHost();
});
afterEach(() => {
  unbind();
  cleanup();
  tabSurfaces.clear();
  studioCommands.clear();
  vi.unstubAllGlobals();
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

  describe("canonical routine Chat", () => {
    const runtimeSlot = "owned-laptop";
    const api = createApiClient({ baseUrl: "https://example.test", getRuntimeSlot: () => runtimeSlot, fetchFn: vi.fn() });
    const ref = { kind: "chat" as const, computerId: `computer:${runtimeSlot}`, chatId: "chat_routine_run" };

    beforeEach(() => {
      useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot, api });
    });

    afterEach(() => {
      useConnection.setState(useConnection.getInitialState());
    });

    it("opens a matching run in the existing canonical Chat tab", () => {
      useTabs.getState().openTab({ kind: "chat", title: "Chat", chatView: "draft" });
      const previousTabId = useTabs.getState().activeTabId;
      studioHost.host.openTab(ref, { title: "Daily routine" });
      expect(useTabs.getState().tabs).toEqual([
        expect.objectContaining({ id: previousTabId, kind: "work", workRoute: "chat", chatId: ref.chatId,
          chatView: "conversation", chatTitle: "Daily routine" }),
      ]);
      expect(useTabs.getState().activeTabId).toBe(previousTabId);
    });

    it("ignores another runtime or a signed-in runtime without a connected client", () => {
      studioHost.host.openTab({ ...ref, computerId: "computer:primary" });
      useConnection.setState({ api: null });
      studioHost.host.openTab(ref);
      expect(useTabs.getState().tabs).toEqual([]);
    });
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

  it("takes over Studio for a registered full page and restores the exact prior tab on Back", () => {
    const ref = { kind: "builtin" as const, computerId: "local", path: "__schedules__" };
    registerTabSurface({ id: "schedules", kind: "builtin", path: ref.path, title: "Schedules", page: true, railId: "schedules",
      component: ({ onBack }) => <button type="button" onClick={onBack}>Back to Studio</button> });
    registerTabSurface({ id: "prior", kind: "builtin", path: "__prior__", title: "Prior", component: () => <div>Prior content</div> });
    registerTabSurface({ id: "other", kind: "builtin", path: "__other__", title: "Other", component: () => <div>Other content</div> });
    const removeRail = registerRailItem({ id: "schedules", label: "Schedules", icon: Brain, onSelect: () => studioHost.host.openTab(ref) });
    try {
      studioHost.host.openTab({ ...ref, path: "__prior__" });
      const prior = useTabs.getState().activeTabId;
      studioHost.host.openTab({ ...ref, path: "__other__" });
      useTabs.getState().focusTab(prior!);
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      expect(screen.queryByRole("tab", { name: /Prior/, selected: true })).not.toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Schedules" }));
      expect(screen.getByRole("button", { name: "Back to Studio" })).toBeVisible();
      expect(screen.getByRole("button", { name: "Schedules" }).getAttribute("aria-current")).toBe("page");
      expect(screen.queryByRole("tablist")).toBeNull();
      expect(screen.queryByRole("listbox", { name: "Computers" })).toBeNull();
      expect(useTabs.getState().tabs).toHaveLength(3);
      const back = screen.getByRole("button", { name: "Back to Studio" });
      back.focus();
      fireEvent.click(back);
      expect(useTabs.getState().activeTabId).toBe(prior);
      expect(screen.getByRole("tab", { name: /Prior/, selected: true })).toHaveFocus();
      expect(screen.getByRole("listbox", { name: "Computers" })).toBeDefined();
    } finally { removeRail(); }
  });

  it("leaves an empty Studio after closing a full page with no preceding app", () => {
    const ref = { kind: "builtin" as const, computerId: "local", path: "__schedules__" };
    registerTabSurface({ id: "schedules", kind: "builtin", path: ref.path, title: "Schedules", page: true,
      component: ({ onBack }) => <button type="button" onClick={onBack}>Back to Studio</button> });
    studioHost.host.openTab(ref);
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const back = screen.getByRole("button", { name: "Back to Studio" });
    back.focus();
    fireEvent.click(back);
    expect(screen.getByRole("region", { name: /Nothing open on/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "New chat" })).toHaveFocus();
    expect(useTabs.getState().tabs).toHaveLength(0);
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
