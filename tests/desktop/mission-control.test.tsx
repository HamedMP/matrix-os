// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MissionControl from "../../desktop/src/renderer/src/features/mission-control/MissionControl";
import { codingAgentRuntimeScope } from "../../desktop/src/shared/coding-agent-project-workspace";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useBoard, type Project } from "../../desktop/src/renderer/src/stores/board";
import { useCodingAgentWorkspace } from "../../desktop/src/renderer/src/stores/coding-agent-workspace";
import { useShellSessions } from "../../desktop/src/renderer/src/stores/shell-sessions";
import { useUi } from "../../desktop/src/renderer/src/stores/ui";
import { useTabs } from "../../desktop/src/renderer/src/stores/tabs";
import { clearDesktopApps } from "./apps-query-test-utils";
import { useDesktopStudioGate } from "../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags";
import { useStudioShell } from "../../desktop/src/renderer/src/stores/studio/studio-shell";
import { useDesktopAccountTerminalAppearance } from "../../desktop/src/renderer/src/features/terminal/desktop-account-appearance";
vi.mock("../../desktop/src/renderer/src/features/terminal/desktop-account-appearance", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDesktopAccountTerminalAppearance: vi.fn(),
}));
vi.mock("../../desktop/src/renderer/src/features/desktop-shell/NativeDesktopShell", () => ({
  default: () => <div data-testid="native-desktop-shell" />,
}));
vi.mock("../../desktop/src/renderer/src/features/embeds/EmbedHost", () => ({
  default: () => <div data-testid="embed-host" />,
}));
vi.mock("../../desktop/src/renderer/src/features/workspace/TaskWorkspace", () => ({
  default: () => <div data-testid="task-workspace" />,
}));
vi.mock("../../desktop/src/renderer/src/features/settings/SettingsView", () => ({
  default: () => <div data-testid="settings-view" />,
}));
vi.mock("../../desktop/src/renderer/src/features/threads/Composer", () => ({
  default: () => <div data-testid="composer" />,
}));
vi.mock("../../desktop/src/renderer/src/features/palette/CommandPalette", () => ({
  default: () => <div data-testid="command-palette" />,
}));
vi.mock("@desktop/renderer/src/features/onboarding/GettingStartedPopover", () => ({
  default: () => <button type="button">Getting started</button>,
}));
vi.mock("../../desktop/src/renderer/src/features/mission-control/shortcuts", () => ({
  useGlobalShortcuts: () => undefined,
}));
vi.mock("../../desktop/src/renderer/src/lib/kernel-wiring", () => ({
  wireKernel: () => () => undefined,
}));
vi.mock("../../desktop/src/renderer/src/features/studio/DesktopStudioRoot", () => ({
  DesktopStudioRoot: () => <div data-testid="studio-root" />,
}));

describe("MissionControl", () => {
  beforeEach(() => {
    // A gated Studio host subscribes to folder deep links even while Desktop is active.
    vi.stubGlobal("operator", { invoke: vi.fn(async () => ({ link: null })), on: vi.fn(() => () => undefined) });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    clearDesktopApps();
    useTabs.setState(useTabs.getInitialState(), true);
    useShellSessions.setState({
      ...useShellSessions.getInitialState(),
      load: vi.fn().mockResolvedValue([]),
    });
  });

  // D42: the account terminal look loaded only inside TerminalsTab, so Studio's single terminal pane (and any
  // Desktop terminal without that tab) never got it. It loads once for the signed-in window.
  it("loads the account terminal look once for the signed-in window", () => {
    vi.mocked(useDesktopAccountTerminalAppearance).mockClear();
    render(<MissionControl />);
    expect(useDesktopAccountTerminalAppearance).toHaveBeenCalled();
    expect(new Set(vi.mocked(useDesktopAccountTerminalAppearance).mock.calls.map(([api]) => api)).size).toBe(1);
  });

  // Fault (Hamed P0, 215a05d947): DesktopViewHost provided the Studio entry only around the Desktop shell, but
  // the visible view menu lives in NavigationHeader's tab strip, a sibling. It fell back to the legacy
  // Desktop/Canvas menu, so after switching to Desktop there was no visible way back to Studio.
  it("the Desktop header's view menu offers Studio when it's available, and it opens Studio", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
    window.HTMLElement.prototype.releasePointerCapture = vi.fn();
    useDesktopStudioGate.setState({ shell: true });
    useStudioShell.setState({ hydrated: true, active: false });
    try {
      render(<MissionControl />);
      const trigger = screen.getByTitle("Desktop and Canvas views");
      act(() => { fireEvent.keyDown(trigger, { key: "Enter" }); });
      fireEvent.click(await screen.findByRole("menuitem", { name: /Studio view/ }));
      await waitFor(() => expect(useStudioShell.getState().active).toBe(true));
    } finally {
      useDesktopStudioGate.setState({ shell: null });
      useStudioShell.setState({ active: false });
    }
  });

  // Hamed 14:4x (projects are folders, no modal): Studio shows no New project dialog, and never the Desktop one either.
  it("in Studio, a New project request opens no dialog", () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    useDesktopStudioGate.setState({ shell: true });
    useStudioShell.setState({ hydrated: true, active: true });
    useUi.setState({ createProjectOpen: true });
    try {
      render(<MissionControl />);
      expect(screen.queryByRole("dialog", { name: "New project" })).toBeNull();
      expect(screen.queryByText("Create a project")).toBeNull();
    } finally {
      useUi.setState({ createProjectOpen: false });
      useDesktopStudioGate.setState({ shell: null });
      useStudioShell.setState({ active: false });
    }
  });

  it("uses the native desktop shell instead of permanent sidebar chrome", () => {
    render(<MissionControl />);

    expect(screen.getByTestId("native-desktop-shell")).toBeTruthy();
    expect(screen.queryByTestId("sidebar")).toBeNull();
    expect(screen.queryByTestId("mission-control-content-surface")).toBeNull();
    expect(useTabs.getState().tabs).toEqual([]);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useStudioShell.getState().flush();
    vi.unstubAllGlobals();
    useConnection.setState({
      status: "loading",
      handle: null,
      platformHost: "",
      runtimeSlot: "primary",
      api: null,
    });
    useBoard.setState({
      projects: [],
      activeProjectSlug: null,
      cardsByProject: {},
      firstLoadPending: false,
      refreshing: false,
      error: null,
    });
    useUi.setState({
      view: { kind: "board" },
      composerOpen: false,
      paletteOpen: false,
    });
  });

  it("logs restore selection failures instead of detaching the rejected promise", async () => {
    const projects: Project[] = [{ slug: "saved-project", name: "Saved Project" }];
    const api = { get: vi.fn() };
    const loadProjects = vi.fn(async () => {
      useBoard.setState({ projects });
    });
    const selectProject = vi.fn(async () => {
      throw new Error("project refresh failed");
    });
    const invoke = vi.fn(async () => ({ value: "saved-project" }));
    vi.stubGlobal("operator", {
      invoke,
      on: vi.fn(),
    });
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      api: api as never,
    });
    useBoard.setState({
      loadProjects,
      selectProject,
      projects: [],
      activeProjectSlug: null,
      cardsByProject: {},
    });

    render(<MissionControl />);

    await waitFor(() => {
      expect(selectProject).toHaveBeenCalledWith(api, "saved-project");
    });
    expect(console.warn).toHaveBeenCalledWith(
      "[mission-control] restore last project failed:",
      "project refresh failed",
    );
  });

  it("loads canonical shell sessions immediately for the signed-in desktop", async () => {
    const api = { get: vi.fn() };
    const load = vi.fn().mockResolvedValue([]);
    useShellSessions.setState({ load });
    useBoard.setState({ loadProjects: vi.fn(async () => undefined) });
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      api: api as never,
    });

    render(<MissionControl />);

    await waitFor(() => expect(load).toHaveBeenCalledWith(api));
  });

  it("warms the app catalog before the Apps tab is opened", async () => {
    const api = { get: vi.fn().mockResolvedValue({ apps: [] }) };
    useBoard.setState({ loadProjects: vi.fn(async () => undefined) });
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      api: api as never,
    });

    render(<MissionControl />);

    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/apps", expect.objectContaining({ signal: expect.any(AbortSignal) })));
  });

  it("warms resolved catalog icons during desktop startup", async () => {
    const api = { get: vi.fn().mockResolvedValue({ apps: [{ slug: "notes", name: "Notes" }] }) };
    useBoard.setState({ loadProjects: vi.fn(async () => undefined) });
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      api: api as never,
    });

    render(<MissionControl />);

    await waitFor(() => expect(document.head.querySelector('link[href="https://platform.test/icons/notes.png"]')).not.toBeNull());
  });

  it("restarts shell synchronization when the selected runtime changes", async () => {
    const api = { get: vi.fn() };
    const load = vi.fn().mockResolvedValue([]);
    useShellSessions.setState({ load });
    useBoard.setState({ loadProjects: vi.fn(async () => undefined) });
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      api: api as never,
    });

    render(<MissionControl />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    act(() => useConnection.setState({ runtimeSlot: "preview" }));

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("selects a valid project from the new runtime instead of restoring a stale slug", async () => {
    const api = { get: vi.fn() };
    const loadProjects = vi.fn(async () => {
      const runtimeSlot = useConnection.getState().runtimeSlot;
      useBoard.setState({
        projects: runtimeSlot === "preview"
          ? [{ slug: "preview-project", name: "Preview Project" }]
          : [{ slug: "main-project", name: "Main Project" }],
      });
    });
    const selectProject = vi.fn(async (_api, slug: string) => {
      useBoard.setState({ activeProjectSlug: slug });
    });
    vi.stubGlobal("operator", {
      invoke: vi.fn(async () => ({ value: "main-project" })),
      on: vi.fn(),
    });
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      api: api as never,
    });
    useBoard.setState({ loadProjects, selectProject, projects: [], activeProjectSlug: null });

    render(<MissionControl />);
    await waitFor(() => expect(selectProject).toHaveBeenCalledWith(api, "main-project"));

    act(() => {
      useBoard.setState({ projects: [], activeProjectSlug: null });
      useConnection.setState({ runtimeSlot: "preview" });
    });

    await waitFor(() => expect(selectProject).toHaveBeenCalledWith(api, "preview-project"));
    expect(useBoard.getState().activeProjectSlug).toBe("preview-project");
  });

  it("claims the runtime scope before the eager coding-agent refresh", async () => {
    const api = { get: vi.fn() };
    const ensureRuntimeScope = vi.fn();
    const refresh = vi.fn(async () => undefined);
    useCodingAgentWorkspace.setState({
      ensureRuntimeScope,
      refresh,
    });
    useBoard.setState({ loadProjects: vi.fn(async () => undefined) });
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      api: api as never,
    });

    render(<MissionControl />);

    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(ensureRuntimeScope).toHaveBeenCalledWith(codingAgentRuntimeScope(useConnection.getState()));
    expect(ensureRuntimeScope.mock.invocationCallOrder[0]).toBeLessThan(refresh.mock.invocationCallOrder[0]!);
  });
});
