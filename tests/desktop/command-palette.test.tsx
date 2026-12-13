// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../desktop/src/renderer/src/lib/feature-flags", () => ({
  CODING_AGENTS_DESKTOP_WORKSPACE: true,
  NATIVE_DESKTOP_WINDOW_SHELL: true,
}));

import CommandPalette from "../../desktop/src/renderer/src/features/palette/CommandPalette";
import type { AgentThreadSummary, RuntimeSummary, TerminalSessionSummary, TerminalTab } from "../../packages/contracts/src/index";
import { desktopQueryClient } from "../../desktop/src/renderer/src/lib/query-client";
import { useBoard } from "../../desktop/src/renderer/src/stores/board";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useProjectChatLauncher } from "../../desktop/src/renderer/src/lib/project-chat";
import { useProjectView } from "../../desktop/src/renderer/src/stores/project-view";
import { useProjectWorkspaces } from "../../desktop/src/renderer/src/stores/project-workspaces";
import { useSessions } from "../../desktop/src/renderer/src/stores/sessions";
import { useShellSessions } from "../../desktop/src/renderer/src/stores/shell-sessions";
import { useTabs } from "../../desktop/src/renderer/src/stores/tabs";
import { useUi } from "../../desktop/src/renderer/src/stores/ui";
import { useCodingAgentWorkspace } from "../../desktop/src/renderer/src/stores/coding-agent-workspace";
import { useShortcuts } from "../../desktop/src/renderer/src/stores/shortcuts";
import { resolveShortcuts } from "../../packages/contracts/src/keyboard-shortcuts";
import { currentAppsQueryKey } from "./apps-query-test-utils";

function threadSummary(id: string, overrides: Partial<AgentThreadSummary> = {}): AgentThreadSummary {
  return {
    id,
    providerId: "codex",
    title: `Thread ${id}`,
    status: "running",
    attention: "none",
    createdAt: "2026-07-07T00:00:00.000Z",
    updatedAt: "2026-07-07T00:00:00.000Z",
    ...overrides,
  };
}

function runtimeSummaryWithThreads(options: {
  activeThreads?: AgentThreadSummary[];
  attentionThreads?: AgentThreadSummary[];
  terminalSessions?: TerminalSessionSummary[];
  terminalTabs?: TerminalTab[];
} = {}): RuntimeSummary {
  return {
    runtime: {
      id: "runtime-local",
      label: "Local Matrix",
      status: "available",
    },
    serverTime: "2026-07-07T00:00:00.000Z",
    capabilities: [{ id: "codingAgentsDesktopWorkspace", enabled: true }],
    limits: {
      maxPromptBytes: 16384,
      maxAttachmentCount: 8,
      maxTerminalInputBytes: 4096,
      maxListItems: 50,
    },
    providers: [],
    projects: { items: [], hasMore: false, limit: 20 },
    activeThreads: { items: options.activeThreads ?? [], hasMore: false, limit: 20 },
    attentionThreads: { items: options.attentionThreads ?? [], hasMore: false, limit: 20 },
    terminalSessions: { items: options.terminalSessions ?? [], hasMore: false, limit: 20 },
    terminalWorkspaces: {
      items: options.terminalTabs?.length ? [{
        id: "tws_00000000000000000000000000000001",
        scope: "project",
        projectId: "matrix-os",
        canonicalSize: { cols: 120, rows: 36 },
        status: "running",
        revision: 1,
        createdAt: "2026-07-07T00:00:00.000Z",
        updatedAt: "2026-07-07T00:00:00.000Z",
        tabs: options.terminalTabs,
      }] : [],
      hasMore: false,
      limit: 20,
    },
    previewSessions: { items: [], hasMore: false, limit: 20 },
    recentActivity: { items: [], hasMore: false, limit: 20 },
  };
}

function terminalSessionSummary(id: string, overrides: Partial<TerminalSessionSummary> = {}): TerminalSessionSummary {
  return {
    id,
    name: `matrix-${id}`,
    status: "running",
    attachable: true,
    createdAt: "2026-07-07T00:00:00.000Z",
    updatedAt: "2026-07-07T00:00:00.000Z",
    ...overrides,
  };
}

function terminalTabSummary(id: string, overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    workspaceId: "tws_00000000000000000000000000000001",
    name: `matrix-${id}`,
    status: "running",
    cwd: "projects/matrix-os",
    revision: 1,
    order: 0,
    createdAt: "2026-07-07T00:00:00.000Z",
    updatedAt: "2026-07-07T00:00:00.000Z",
    ...overrides,
  };
}

describe("CommandPalette", () => {
  beforeEach(() => {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(window, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: ResizeObserverStub,
    });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute("open", "");
      this.tabIndex = -1;
      this.focus();
    };
    window.HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute("open");
    };
    useUi.setState({ paletteOpen: true, createTaskOpen: false, createProjectOpen: false, composerOpen: false });
    useBoard.setState({ activeProjectSlug: null, projects: [] });
    useSessions.setState({ sessions: [] });
    useShellSessions.setState({ ...useShellSessions.getInitialState(), load: vi.fn().mockResolvedValue(undefined) }, true);
    useTabs.setState({ tabs: [], activeTabId: null, openTab: vi.fn() });
    useProjectView.setState({ entries: {}, runtimeScope: null });
    useProjectWorkspaces.setState({ entries: {} });
    useProjectChatLauncher.setState({ composerRequest: null });
    Object.defineProperty(window, "operator", {
      configurable: true,
      value: {
        invoke: vi.fn(async (channel: string) => {
          if (channel === "state:set") return { ok: true };
          throw new Error(`unexpected channel ${channel}`);
        }),
        on: vi.fn(() => () => undefined),
      },
    });
    useCodingAgentWorkspace.setState({
      summary: null,
      reviewsStatus: "idle",
      reviews: null,
      reviewsError: null,
      selectedReviewId: null,
      selectReview: vi.fn().mockResolvedValue(undefined),
      loadThreadSnapshot: vi.fn().mockResolvedValue(undefined),
    });
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      api: { get: vi.fn() } as never,
    });
    desktopQueryClient.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useShortcuts.setState({ snapshot: null });
  });

  function loadBindings(overrides: Record<string, string[]> = {}) {
    const document = { version: 1 as const, overrides };
    useShortcuts.setState({ snapshot: { platform: "mac", overrides: document, effective: resolveShortcuts(document, "mac") } });
  }

  it("shows the current bindings and hides hints before they load", () => {
    const view = render(<CommandPalette />);
    expect(screen.queryByText("⌘K")).toBeNull();
    view.unmount();

    loadBindings({ "nav.palette": ["Cmd+Shift+K"] });
    render(<CommandPalette />);

    expect(screen.getByText("⌘⇧K")).not.toBeNull();
    expect(screen.getByText("⌘⇧J")).not.toBeNull();
    expect(screen.getByText("⌘,")).not.toBeNull();
  });

  it("focuses the search input after the native dialog opens", async () => {
    render(<CommandPalette />);

    const input = screen.getByPlaceholderText("Type a command or search…");
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.className).toContain("focus-visible:shadow-none");
  });

  // Hamed P0 (item 15): in Studio, the palette's Open Terminal must start on the selected computer like ⌘T.
  it("Open Terminal in Studio starts on the selected computer (This Mac → local shell)", async () => {
    const { useStudioTabsView, useStudioTarget } = await import("../../desktop/src/renderer/src/features/studio/studio-actions");
    const invoke = vi.mocked(window.operator.invoke);
    invoke.mockImplementation(async (channel: string) => {
      if (channel === "local-terminal:create") return { status: "ready", id: "t7" } as never;
      if (channel === "state:set") return { ok: true } as never;
      throw new Error(`unexpected channel ${channel}`);
    });
    useStudioTabsView.setState({ mounted: true });
    useStudioTarget.setState({ selection: "local" });
    try {
      render(<CommandPalette />);
      await act(async () => { fireEvent.click(screen.getByText("Open Terminal")); });
      await waitFor(() => expect(useTabs.getState().openTab).toHaveBeenCalledWith({ kind: "terminal", title: "Terminal", sessionName: "local:t7" }));
      expect(invoke).toHaveBeenCalledWith("local-terminal:create", { cols: 100, rows: 30 });
      expect(useTabs.getState().openTab).not.toHaveBeenCalledWith({ kind: "terminals", title: "Terminal" });
    } finally {
      useStudioTabsView.setState({ mounted: false });
      useStudioTarget.setState({ selection: "all" });
    }
  });

  // Visual QA P1 (bugs/ux-shortcuts-focus-215a05d947.md): Escape closed the palette but left focus on <body>.
  it("Escape returns focus to where it was before the palette opened", async () => {
    useUi.setState({ paletteOpen: false });
    const before = document.createElement("textarea");
    document.body.appendChild(before);
    before.focus();
    render(<CommandPalette />);
    act(() => { useUi.setState({ paletteOpen: true }); });
    const input = screen.getByPlaceholderText("Type a command or search…");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(before));
    before.remove();
  });

  it("provides the categorized command-center design without losing command behavior", async () => {
    useBoard.setState({
      activeProjectSlug: null,
      projects: [{ slug: "matrix-os", name: "Matrix OS" }],
    });

    loadBindings();
    render(<CommandPalette />);

    expect(screen.getByText("⌘K")).not.toBeNull();
    const input = screen.getByPlaceholderText("Type a command or search…");
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "All",
      "Projects",
      "Actions",
      "Settings",
    ]);

    fireEvent.click(screen.getByRole("tab", { name: "Projects" }));
    expect(screen.getByText("Matrix OS")).not.toBeNull();
    expect(screen.queryByText("Open Terminal")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Actions" }));
    const terminalItem = screen.getByText("Open Terminal").closest("[cmdk-item]");
    expect(terminalItem?.hasAttribute("data-instant-list-hover")).toBe(true);
    expect(screen.queryByText("Matrix OS")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByText("Open settings")).not.toBeNull();
    expect(screen.queryByText("Open Terminal")).toBeNull();
  });

  // Fault (parity with the Web fix, integrator bug ws3-cmdk-agents-query-ranks-game-center-first): cmdk's
  // default fuzzy scorer ranked "Game Center" (letters a-g-e-n-t-s scattered) above "Open Agents".
  it("ranks a whole-word match above scattered letters", async () => {
    window.HTMLElement.prototype.scrollTo = vi.fn() as unknown as typeof window.HTMLElement.prototype.scrollTo;
    const { registerStudioCommand, studioCommands } = await import("@matrix-os/ui/studio");
    const { useDesktopStudioGate } = await import("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags");
    useDesktopStudioGate.setState({ shell: true });
    studioCommands.clear();
    registerStudioCommand({ id: "app.game-center", title: "Game Center", group: "Apps", keywords: ["apps/games/index.html"], run: vi.fn() });
    registerStudioCommand({ id: "agents.open", title: "Open Agents", group: "Agents", run: vi.fn() });
    registerStudioCommand({ id: "rabbits.open", title: "Open Rabbits", group: "Rabbits", run: vi.fn() });
    render(<CommandPalette />);
    const input = screen.getByPlaceholderText("Type a command or search…");
    fireEvent.change(input, { target: { value: "Agents" } });
    try {
      await waitFor(() => expect(document.querySelector("[cmdk-item][data-selected='true']")?.textContent).toContain("Open Agents"));
    } finally {
      studioCommands.clear();
    }
  });

  // Fault (bugs/visual-desktop-topbar-view-switcher.md): ⌘K "Studio" found nothing on Electron Desktop.
  it("lists Switch to Studio while Studio is available, and it opens Studio", async () => {
    const { registerDesktopStudioBuiltins } = await import("../../desktop/src/renderer/src/features/studio/desktop-studio-builtins");
    const { useDesktopStudioGate } = await import("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags");
    const { useStudioShell } = await import("../../desktop/src/renderer/src/stores/studio/studio-shell");
    const { studioCommands } = await import("@matrix-os/ui/studio");
    const previousScrollTo = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = vi.fn();
    useDesktopStudioGate.setState({ shell: true });
    useStudioShell.setState({ active: false });
    registerDesktopStudioBuiltins();
    try {
      render(<CommandPalette />);
      fireEvent.change(screen.getByPlaceholderText("Type a command or search…"), { target: { value: "Studio" } });
      fireEvent.click(await screen.findByText("Switch to Studio"));
      expect(useStudioShell.getState().active).toBe(true);
    } finally {
      act(() => {
        studioCommands.clear();
        useDesktopStudioGate.setState({ shell: null });
        useStudioShell.getState().flush();
        useStudioShell.setState({ active: false });
      });
      HTMLElement.prototype.scrollTo = previousScrollTo;
    }
  });

  it("forces an app catalog retry after a previous palette load failed", async () => {
    await desktopQueryClient.fetchQuery({
      queryKey: currentAppsQueryKey(),
      queryFn: () => Promise.reject(new Error("server")),
      retry: false,
    }).catch(() => undefined);
    const get = vi.fn().mockResolvedValue({ apps: [] });
    useConnection.setState({ api: { get } as never });

    render(<CommandPalette />);

    await waitFor(() => {
      expect(get).toHaveBeenCalledWith("/api/apps", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });
  });

  it("does not duplicate a workspace tab already represented by the terminal store", async () => {
    const openTab = vi.fn();
    useSessions.setState({
      sessions: [{ name: "Workspace Only", attachName: "workspace-only", status: "active", source: "workspace" }],
    });
    useShellSessions.setState({
      sessions: [{
        name: "tws_00000000000000000000000000000001:tt_00000000000000000000000000000001",
        workspaceId: "tws_00000000000000000000000000000001",
        tabId: "tt_00000000000000000000000000000001",
        revision: 1,
        workspaceRevision: 1,
        cwd: "projects/matrix-os",
        status: "active",
        subtitle: "matrix-main",
      }],
    });
    useCodingAgentWorkspace.setState({
      summary: runtimeSummaryWithThreads({
        terminalTabs: [
          terminalTabSummary("tt_00000000000000000000000000000001", {
            name: "matrix-main",
          }),
        ],
      }),
    });
    useTabs.setState({ openTab });

    render(<CommandPalette />);

    expect(screen.queryByText("Workspace Only")).toBeNull();
    expect(screen.queryByText("Open terminal matrix-main")).toBeNull();
    expect(openTab).not.toHaveBeenCalled();
  });

  it("no longer offers a retired Agents workspace entry", async () => {
    render(<CommandPalette />);

    expect(screen.queryByText("Open Agents")).toBeNull();
  });

  // Visual QA bugs/studio-palette-no-files-197e0661bb.md: typing "Files" found nothing.
  it("offers Open Files, which opens the Files tab", () => {
    render(<CommandPalette />);

    fireEvent.click(screen.getByText("Open Files"));

    expect(useTabs.getState().openTab).toHaveBeenCalledWith({ kind: "files", title: "Files", slug: "files", closable: false });
  });

  it("opens the native App Launcher without creating an Apps tab", () => {
    render(<CommandPalette />);

    fireEvent.click(screen.getByText("Open Apps"));

    expect(useUi.getState().appLauncherOpen).toBe(true);
    expect(useTabs.getState().openTab).not.toHaveBeenCalledWith({ kind: "apps", title: "Apps" });
  });

  it("opens project results on the overview instead of restoring a stale subview", () => {
    const openTab = vi.fn();
    useTabs.setState({ openTab });
    useBoard.setState({ projects: [{ slug: "matrix-os", name: "Matrix OS" }] });
    useProjectView.setState({
      entries: {
        "matrix-os": { view: "chats", selectedThreadId: "thread-old", touchedAt: Date.now() },
      },
    });

    render(<CommandPalette />);
    fireEvent.click(screen.getByText("Matrix OS"));

    expect(useProjectView.getState().viewFor("matrix-os")).toBe("overview");
    expect(openTab).toHaveBeenCalledWith({
      kind: "project",
      projectSlug: "matrix-os",
      title: "Matrix OS",
    });
  });

  it("opens project results on a remembered Board", () => {
    useTabs.setState({ openTab: vi.fn() });
    useBoard.setState({ projects: [{ slug: "matrix-os", name: "Matrix OS" }] });
    useProjectView.setState({
      entries: { "matrix-os": { view: "board", selectedThreadId: null, touchedAt: Date.now() } },
    });

    render(<CommandPalette />);
    fireEvent.click(screen.getByText("Matrix OS"));

    expect(useProjectView.getState().viewFor("matrix-os")).toBe("board");
  });

  it("opens the active project's task board", () => {
    const openTab = vi.fn();
    useTabs.setState({ openTab });
    useBoard.setState({ projects: [{ slug: "matrix-os", name: "Matrix OS" }], activeProjectSlug: "matrix-os" });
    useProjectView.setState({ entries: {} });

    render(<CommandPalette />);
    fireEvent.click(screen.getByText("Open Matrix OS board"));

    expect(useProjectView.getState().viewFor("matrix-os")).toBe("board");
    expect(openTab).toHaveBeenCalledWith({ kind: "project", projectSlug: "matrix-os", title: "Matrix OS" });
  });

  // Fault detected: the board command used the catalog's startup selection, so after opening
  // another project from the Chat sidebar it still offered the first project's board.
  it("offers the open project tab's board over the catalog selection", () => {
    const openTab = vi.fn();
    useTabs.setState({
      openTab, activeTabId: "tab_beta",
      tabs: [{ id: "tab_beta", kind: "work", workRoute: "project", projectSlug: "beta", title: "Chat" } as never],
    });
    useBoard.setState({ projects: [{ slug: "alpha", name: "Alpha" }, { slug: "beta", name: "Beta" }], activeProjectSlug: "alpha" });
    useProjectView.setState({ entries: {} });

    render(<CommandPalette />);
    expect(screen.queryByText("Open Alpha board")).toBeNull();
    fireEvent.click(screen.getByText("Open Beta board"));
    expect(openTab).toHaveBeenCalledWith({ kind: "project", projectSlug: "beta", title: "Beta" });
  });

  it("routes new agent runs into the default project's chats view", async () => {
    const openTab = vi.fn();
    useTabs.setState({ openTab });
    useBoard.setState({
      projects: [{ slug: "matrix-os", name: "Matrix OS" }],
      activeProjectSlug: "matrix-os",
    });

    render(<CommandPalette />);

    const focusRequestId = useCodingAgentWorkspace.getState().composerFocusRequestId;
    fireEvent.click(screen.getByText("New agent run"));

    expect(openTab).toHaveBeenCalledWith({
      kind: "project",
      projectSlug: "matrix-os",
      title: "Matrix OS",
    });
    expect(useProjectChatLauncher.getState().composerRequest).toMatchObject({ projectId: "matrix-os" });
    expect(useCodingAgentWorkspace.getState().composerFocusRequestId).toBe(focusRequestId + 1);
    expect(useUi.getState().composerOpen).toBe(false);
  });

  it("opens the project chats view without composer focus when thread creation is unavailable", async () => {
    const openTab = vi.fn();
    useTabs.setState({ openTab });
    useBoard.setState({
      projects: [{ slug: "matrix-os", name: "Matrix OS" }],
      activeProjectSlug: "matrix-os",
    });
    useCodingAgentWorkspace.setState({ summary: runtimeSummaryWithThreads() });

    render(<CommandPalette />);

    const focusRequestId = useCodingAgentWorkspace.getState().composerFocusRequestId;
    fireEvent.click(screen.getByText("New agent run"));

    expect(openTab).toHaveBeenCalledWith({
      kind: "project",
      projectSlug: "matrix-os",
      title: "Matrix OS",
    });
    expect(useProjectChatLauncher.getState().composerRequest).toBeNull();
    expect(useCodingAgentWorkspace.getState().composerFocusRequestId).toBe(focusRequestId);
    expect(useUi.getState().composerOpen).toBe(false);
  });

  it("falls back to the legacy composer when the runtime has no projects", async () => {
    render(<CommandPalette />);

    fireEvent.click(screen.getByText("New agent run"));

    expect(useUi.getState().composerOpen).toBe(true);
  });

  it("opens loaded coding-agent reviews in their project's chats view", async () => {
    const openTab = vi.fn();
    const selectReview = vi.fn().mockResolvedValue(undefined);
    useTabs.setState({ openTab });
    useCodingAgentWorkspace.setState({
      reviewsStatus: "ready",
      reviews: {
        items: [
          {
            id: "rev_desktop_1",
            projectId: "matrix-os",
            worktreeId: "wt_desktop_1",
            status: "reviewing",
            pullRequestNumber: 758,
            round: 2,
            maxRounds: 3,
            reviewer: "matrix-reviewer",
            implementer: "matrix-implementer",
            findings: { total: 3, high: 1, medium: 1, low: 1 },
            updatedAt: "2026-07-06T00:02:00.000Z",
          },
        ],
        hasMore: false,
        limit: 50,
      },
      selectReview,
    });

    render(<CommandPalette />);

    fireEvent.click(screen.getByText("Open review PR #758"));

    expect(openTab).toHaveBeenCalledWith({
      kind: "project",
      projectSlug: "matrix-os",
      title: "matrix-os",
    });
    expect(selectReview).toHaveBeenCalledWith("rev_desktop_1");
  });

  it("opens loaded coding-agent threads in their project's chats view", async () => {
    const openTab = vi.fn();
    const loadThreadSnapshot = vi.fn().mockResolvedValue(undefined);
    useTabs.setState({ openTab });
    useCodingAgentWorkspace.setState({
      summary: runtimeSummaryWithThreads({
        activeThreads: [
          threadSummary("thread_alpha", {
            title: "Fix settings route",
            projectId: "matrix-os",
            updatedAt: "2026-07-07T00:04:00.000Z",
          }),
        ],
      }),
      loadThreadSnapshot,
    });

    render(<CommandPalette />);

    fireEvent.click(screen.getByText("Open thread Fix settings route"));

    // The canonical owner lookup finds none here, so the agent-thread route follows.
    await waitFor(() => expect(openTab).toHaveBeenCalledWith({
      kind: "project",
      projectSlug: "matrix-os",
      title: "matrix-os",
    }));
    await waitFor(() => expect(loadThreadSnapshot).toHaveBeenCalledWith("thread_alpha"));
  });

  it("uses linked agent-session titles instead of repeating the generic thread title", () => {
    useShellSessions.setState({
      sessions: [
        {
          name: "support-chat-fix",
          status: "active",
          agent: "codex",
          subtitle: "Fix support chat",
          cwd: "projects/matrix-os",
        },
        {
          name: "browser-tabs",
          status: "active",
          agent: "claude",
          subtitle: "Improve Browser tabs",
          cwd: "projects/matrix-os",
        },
        {
          name: "bright-tide",
          status: "active",
          agent: "pi",
          cwd: "projects/matrix-os",
        },
      ],
    });
    useCodingAgentWorkspace.setState({
      summary: runtimeSummaryWithThreads({
        activeThreads: [
          threadSummary("thread_support", {
            title: "Coding agent run",
            terminalSessionId: "term_support",
          }),
          threadSummary("thread_browser", {
            title: "Coding agent run",
            terminalSessionId: "term_browser",
          }),
          threadSummary("thread_untitled", {
            title: "Coding agent run",
            terminalSessionId: "term_untitled",
          }),
          threadSummary("thread_stale_terminal", {
            title: "Coding agent run",
            terminalSessionId: "term_no_longer_live",
            projectId: "matrix-os",
          }),
        ],
        terminalSessions: [
          terminalSessionSummary("term_support", { name: "support-chat-fix" }),
          terminalSessionSummary("term_browser", { name: "browser-tabs" }),
          terminalSessionSummary("term_untitled", { name: "bright-tide" }),
        ],
      }),
    });

    render(<CommandPalette />);

    expect(screen.getByText("Open thread Fix support chat")).toBeTruthy();
    expect(screen.getByText("Open thread Improve Browser tabs")).toBeTruthy();
    expect(screen.getByText("Open thread bright-tide")).toBeTruthy();
    expect(screen.getByText("Open thread matrix-os agent run")).toBeTruthy();
    expect(screen.queryByText("Open thread Coding agent run")).toBeNull();
  });

  it("opens attachable coding-agent terminal sessions from the command palette", async () => {
    const openTab = vi.fn();
    useTabs.setState({ openTab });
    useShellSessions.setState({ sessions: [] });
    useCodingAgentWorkspace.setState({
      summary: runtimeSummaryWithThreads({
        terminalTabs: [
          terminalTabSummary("tt_00000000000000000000000000000001", {
            name: "matrix-review-758",
          }),
          terminalTabSummary("tt_00000000000000000000000000000002", {
            name: "matrix-stale-review",
            status: "stale",
          }),
          terminalTabSummary("tt_00000000000000000000000000000003", {
            name: "Matrix-Review.123",
          }),
          terminalTabSummary("tt_00000000000000000000000000000004", {
            name: "matrix-review-",
          }),
        ],
      }),
    });

    render(<CommandPalette />);

    expect(screen.getByText("Open terminal matrix-review-758")).toBeTruthy();
    expect(screen.queryByText("Open terminal matrix-stale-review")).toBeNull();
    expect(screen.getByText("Open terminal Matrix-Review.123")).toBeTruthy();
    expect(screen.getByText("Open terminal matrix-review-")).toBeTruthy();

    fireEvent.click(screen.getByText("Open terminal matrix-review-758"));

    expect(openTab).toHaveBeenCalledWith({
      kind: "terminal",
      sessionName: "tws_00000000000000000000000000000001:tt_00000000000000000000000000000001",
      title: "matrix-review-758",
    });
  });

  it("dedupes attention and active thread commands before applying the palette cap", async () => {
    const openTab = vi.fn();
    const loadThreadSnapshot = vi.fn().mockResolvedValue(undefined);
    useTabs.setState({ openTab });
    useCodingAgentWorkspace.setState({
      summary: runtimeSummaryWithThreads({
        attentionThreads: [
          threadSummary("thread_attention", {
            title: "Review deploy approval",
            status: "waiting_for_approval",
            attention: "approval_required",
            updatedAt: "2026-07-07T00:06:00.000Z",
          }),
          threadSummary("thread_duplicate", {
            title: "Shared urgent thread",
            status: "waiting_for_input",
            attention: "input_required",
            projectId: "matrix-os",
            updatedAt: "2026-07-07T00:05:00.000Z",
          }),
        ],
        activeThreads: [
          threadSummary("thread_duplicate", {
            title: "Shared active thread",
            updatedAt: "2026-07-07T00:04:00.000Z",
          }),
          ...Array.from({ length: 20 }, (_, index) =>
            threadSummary(`thread_active_${index}`, {
              title: `Active thread ${index}`,
              updatedAt: `2026-07-07T00:${String(index).padStart(2, "0")}:00.000Z`,
            }),
          ),
        ],
      }),
      loadThreadSnapshot,
    });

    render(<CommandPalette />);

    expect(screen.getByText("Open thread Review deploy approval")).toBeTruthy();
    expect(screen.getByText("Open thread Shared urgent thread")).toBeTruthy();
    expect(screen.queryByText("Open thread Shared active thread")).toBeNull();
    expect(screen.queryByText("Open thread Active thread 18")).toBeNull();

    fireEvent.click(screen.getByText("Open thread Shared urgent thread"));

    // The canonical owner lookup finds none here, so the agent-thread route follows.
    await waitFor(() => expect(openTab).toHaveBeenCalledWith({
      kind: "project",
      projectSlug: "matrix-os",
      title: "matrix-os",
    }));
    await waitFor(() => expect(loadThreadSnapshot).toHaveBeenCalledWith("thread_duplicate"));
  });

  it("prioritizes current reviews before slicing loaded command-palette reviews", async () => {
    const openTab = vi.fn();
    const selectReview = vi.fn().mockResolvedValue(undefined);
    useTabs.setState({ openTab });
    useCodingAgentWorkspace.setState({
      reviewsStatus: "ready",
      reviews: {
        items: [
          ...Array.from({ length: 10 }, (_, index) => ({
            id: `rev_old_${index}`,
            projectId: "matrix-os",
            worktreeId: `wt_old_${index}`,
            status: "approved" as const,
            pullRequestNumber: 700 + index,
            round: 3,
            maxRounds: 3,
            reviewer: "matrix-reviewer",
            implementer: "matrix-implementer",
            updatedAt: `2026-07-05T00:${String(index).padStart(2, "0")}:00.000Z`,
          })),
          {
            id: "rev_recent",
            projectId: "matrix-os",
            worktreeId: "wt_recent",
            status: "reviewing",
            pullRequestNumber: 811,
            round: 1,
            maxRounds: 3,
            reviewer: "matrix-reviewer",
            implementer: "matrix-implementer",
            updatedAt: "2026-07-07T00:00:00.000Z",
          },
        ],
        hasMore: false,
        limit: 50,
      },
      selectReview,
    });

    render(<CommandPalette />);

    expect(screen.getByText("Open review PR #811")).toBeTruthy();
    expect(screen.queryByText("Open review PR #700")).toBeNull();

    fireEvent.click(screen.getByText("Open review PR #811"));

    expect(openTab).toHaveBeenCalledWith({
      kind: "project",
      projectSlug: "matrix-os",
      title: "matrix-os",
    });
    expect(selectReview).toHaveBeenCalledWith("rev_recent");
  });

  it("opens provider setup actions in a foreground terminal from the command palette", async () => {
    const openTab = vi.fn();
    const post = vi.fn(async (path: string) => path.endsWith("/ensure")
      ? { workspace: { id: "tws_00000000000000000000000000000001" } }
      : { tab: { id: "tt_00000000000000000000000000000001" } });
    useTabs.setState({ openTab });
    useConnection.setState({
      api: {
        get: vi.fn(),
        post,
      } as never,
    });
    useCodingAgentWorkspace.setState({
      summary: {
        target: {
          id: "runtime-local",
          label: "Local Matrix",
          status: "available",
        },
        serverTime: "2026-07-07T00:00:00.000Z",
        capabilities: [{ id: "codingAgentsDesktopWorkspace", enabled: true }],
        limits: {
          maxPromptBytes: 16384,
          maxAttachmentCount: 8,
          maxTerminalInputBytes: 4096,
          maxListItems: 50,
        },
        providers: [
          {
            id: "codex",
            displayName: "Codex",
            kind: "codex",
            availability: "setup_required",
            installStatus: "missing",
            authStatus: "missing",
            supportedModes: ["default"],
            defaultMode: "default",
            setupActions: [
              {
                id: "codex",
                kind: "foreground_terminal",
                label: "Install Codex",
                command: "npm install -g --prefix \"$MATRIX_NODE_PREFIX\" @openai/codex@0.144.6",
              },
            ],
          },
        ],
        projects: { items: [], hasMore: false, limit: 20 },
        activeThreads: { items: [], hasMore: false, limit: 20 },
        attentionThreads: { items: [], hasMore: false, limit: 20 },
        terminalWorkspaces: { items: [], hasMore: false, limit: 20 },
      },
    });

    render(<CommandPalette />);

    fireEvent.click(screen.getByText("Install Codex"));

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("/api/terminal/workspaces/tws_00000000000000000000000000000001/tabs", {
        name: "Install Codex",
        cwd: "projects",
        command: ["sh", "-lc", "npm install -g --prefix \"$MATRIX_NODE_PREFIX\" @openai/codex@0.144.6"],
      });
    });
    expect(openTab).toHaveBeenCalledWith({
      kind: "terminals",
      title: "Terminal",
    });
    expect(useTabs.getState().terminalSessionRequest?.sessionName).toBe(
      "tws_00000000000000000000000000000001:tt_00000000000000000000000000000001",
    );
  });

  it("creates distinct setup tabs for similar provider actions", async () => {
    const openTab = vi.fn();
    let tab = 0;
    const post = vi.fn(async (path: string) => {
      if (path.endsWith("/ensure")) return { workspace: { id: "tws_00000000000000000000000000000001" } };
      tab += 1;
      return { tab: { id: `tt_${tab.toString(16).padStart(32, "0")}` } };
    });
    useTabs.setState({ openTab });
    useConnection.setState({
      api: {
        get: vi.fn(),
        post,
      } as never,
    });
    useCodingAgentWorkspace.setState({
      summary: {
        target: {
          id: "runtime-local",
          label: "Local Matrix",
          status: "available",
        },
        serverTime: "2026-07-07T00:00:00.000Z",
        capabilities: [{ id: "codingAgentsDesktopWorkspace", enabled: true }],
        limits: {
          maxPromptBytes: 16384,
          maxAttachmentCount: 8,
          maxTerminalInputBytes: 4096,
          maxListItems: 50,
        },
        providers: [
          {
            id: "codex-alpha-long-provider-one",
            displayName: "Codex One",
            kind: "codex",
            availability: "setup_required",
            installStatus: "missing",
            authStatus: "missing",
            supportedModes: ["default"],
            defaultMode: "default",
            setupActions: [
              {
                id: "setup",
                kind: "foreground_terminal",
                label: "Install Codex One",
                command: "echo setup-one",
              },
            ],
          },
          {
            id: "codex-alpha-long-provider-two",
            displayName: "Codex Two",
            kind: "codex",
            availability: "setup_required",
            installStatus: "missing",
            authStatus: "missing",
            supportedModes: ["default"],
            defaultMode: "default",
            setupActions: [
              {
                id: "setup",
                kind: "foreground_terminal",
                label: "Install Codex Two",
                command: "echo setup-two",
              },
            ],
          },
        ],
        projects: { items: [], hasMore: false, limit: 20 },
        activeThreads: { items: [], hasMore: false, limit: 20 },
        attentionThreads: { items: [], hasMore: false, limit: 20 },
        terminalWorkspaces: { items: [], hasMore: false, limit: 20 },
      },
    });

    render(<CommandPalette />);

    fireEvent.click(screen.getByText("Install Codex One"));
    fireEvent.click(screen.getByText("Install Codex Two"));

    await waitFor(() => {
      expect(post).toHaveBeenCalledTimes(4);
    });
    const tabCreates = post.mock.calls.filter(([path]) => String(path).endsWith("/tabs"));
    expect(tabCreates.map((call) => call[1])).toEqual([
      { name: "Install Codex One", cwd: "projects", command: ["sh", "-lc", "echo setup-one"] },
      { name: "Install Codex Two", cwd: "projects", command: ["sh", "-lc", "echo setup-two"] },
    ]);
  });

  it("keeps the palette open with a generic error when provider setup cannot create a terminal", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const post = vi.fn().mockRejectedValue(new Error("gateway failed at /home/matrix with token secret"));
    useConnection.setState({
      api: {
        get: vi.fn(),
        post,
      } as never,
    });
    useCodingAgentWorkspace.setState({
      summary: {
        target: {
          id: "runtime-local",
          label: "Local Matrix",
          status: "available",
        },
        serverTime: "2026-07-07T00:00:00.000Z",
        capabilities: [{ id: "codingAgentsDesktopWorkspace", enabled: true }],
        limits: {
          maxPromptBytes: 16384,
          maxAttachmentCount: 8,
          maxTerminalInputBytes: 4096,
          maxListItems: 50,
        },
        providers: [
          {
            id: "codex",
            displayName: "Codex",
            kind: "codex",
            availability: "setup_required",
            installStatus: "missing",
            authStatus: "missing",
            supportedModes: ["default"],
            defaultMode: "default",
            setupActions: [
              {
                id: "codex",
                kind: "foreground_terminal",
                label: "Install Codex",
                command: "echo setup",
              },
            ],
          },
        ],
        projects: { items: [], hasMore: false, limit: 20 },
        activeThreads: { items: [], hasMore: false, limit: 20 },
        attentionThreads: { items: [], hasMore: false, limit: 20 },
        terminalWorkspaces: { items: [], hasMore: false, limit: 20 },
      },
    });

    render(<CommandPalette />);

    fireEvent.click(screen.getByText("Install Codex"));

    expect(await screen.findByText("Could not open setup terminal. Try again from Terminal.")).toBeTruthy();
    expect(screen.getByLabelText("Command palette")).toBeTruthy();
    expect(screen.queryByText("/home/matrix")).toBeNull();
    expect(screen.queryByText("token secret")).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith("[palette] Failed to open provider setup terminal:", "Error");
  });

  it("keeps disconnected provider setup actions visible with a recovery error", async () => {
    const openTab = vi.fn();
    useTabs.setState({ openTab });
    useConnection.setState({ api: null });
    useCodingAgentWorkspace.setState({
      summary: {
        target: {
          id: "runtime-local",
          label: "Local Matrix",
          status: "offline",
        },
        serverTime: "2026-07-07T00:00:00.000Z",
        capabilities: [{ id: "codingAgentsDesktopWorkspace", enabled: true }],
        limits: {
          maxPromptBytes: 16384,
          maxAttachmentCount: 8,
          maxTerminalInputBytes: 4096,
          maxListItems: 50,
        },
        providers: [
          {
            id: "codex",
            displayName: "Codex",
            kind: "codex",
            availability: "setup_required",
            installStatus: "missing",
            authStatus: "missing",
            supportedModes: ["default"],
            defaultMode: "default",
            setupActions: [
              {
                id: "codex",
                kind: "foreground_terminal",
                label: "Install Codex",
                command: "echo setup",
              },
            ],
          },
        ],
        projects: { items: [], hasMore: false, limit: 20 },
        activeThreads: { items: [], hasMore: false, limit: 20 },
        attentionThreads: { items: [], hasMore: false, limit: 20 },
        terminalWorkspaces: { items: [], hasMore: false, limit: 20 },
      },
    });

    render(<CommandPalette />);

    fireEvent.click(screen.getByText("Install Codex"));

    expect(screen.getByText("Connect to your Matrix computer before opening setup.")).toBeTruthy();
    expect(screen.getByLabelText("Command palette")).toBeTruthy();
    expect(openTab).not.toHaveBeenCalled();
  });
});
