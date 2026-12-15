// @vitest-environment jsdom

import { desktopLinkWorkspaceId } from "@matrix-os/contracts/desktop-link";
import { HERDR_SESSION_LIST_MAX } from "@matrix-os/contracts/herdr-terminals";
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => { const getToken = async () => null; return { useAuth: () => ({ getToken, userId: "fixture-owner", sessionId: "fixture-session" }) }; });

const paneGridSpy = vi.fn();
const WORKSPACE_ID = "tws_00000000000000000000000000000001";
const TAB_ID = "tt_00000000000000000000000000000001";
const SECOND_TAB_ID = "tt_00000000000000000000000000000002";
const THIRD_TAB_ID = "tt_00000000000000000000000000000003";
const REF_KEY = `${WORKSPACE_ID}:${TAB_ID}`;

vi.mock("../../shell/src/components/terminal/PaneGrid.js", () => ({
  PaneGrid: (props: unknown) => {
    paneGridSpy(props);
    return <div data-testid="terminal-pane-grid" />;
  },
}));

vi.mock("@/components/projects/ProjectSharing", () => ({
  ProjectSharing: ({ projectId }: { projectId: string }) => <button type="button">Share project {projectId}</button>,
}));

vi.mock("@/hooks/useTheme", () => ({
  useTheme: () => ({
    name: "matrix-dark",
    mode: "dark",
    colors: { background: "#1C2019", foreground: "#F0EFE5", primary: "#9CB77A" },
    fonts: { mono: "JetBrains Mono, monospace", sans: "Inter, system-ui, sans-serif" },
    radius: "0.75rem",
  }),
  saveTheme: vi.fn(async () => undefined),
}));

const terminalSettings = {
  appThemeId: "matrix-dark",
  themeId: "system",
  fontSize: 13,
  fontFamily: "JetBrains Mono",
  ligatures: true,
  cursorStyle: "block",
  smoothScroll: true,
  cursorBlink: true,
  setAppThemeId: vi.fn(),
  setThemeId: vi.fn(),
  setFontSize: vi.fn(),
  setFontFamily: vi.fn(),
  setLigatures: vi.fn(),
  setCursorStyle: vi.fn(),
  setSmoothScroll: vi.fn(),
  setCursorBlink: vi.fn(),
};

vi.mock("@/stores/terminal-settings", () => {
  const useTerminalSettings = (selector: (value: typeof terminalSettings) => unknown) => selector(terminalSettings);
  useTerminalSettings.getState = () => terminalSettings;
  return {
    TERMINAL_FONT_FAMILIES: ["JetBrains Mono"],
    DEFAULT_TERMINAL_THEME_ID: "dark",
    DEFAULT_TERMINAL_APP_THEME_ID: "matrix-dark",
    useTerminalSettings,
  };
});
import { TerminalApp } from "../../shell/src/components/terminal/TerminalApp.js";
import { closeLinkedWebTerminal } from "../../shell/src/components/terminal/shell-terminal-close.js";
import {
  doesCompactGitContextFit,
  ShellSessionGroup,
} from "../../shell/src/components/terminal/TerminalSidebarItems.js";
import type { ShellSessionSummary } from "../../shell/src/components/terminal/terminal-session-state.js";
import { getTerminalThemePreset } from "../../shell/src/components/terminal/terminal-themes.js";
import { ChevronsLeftIcon, ChevronsRightIcon } from "../../shell/src/lib/hugeicons.js";
import {
  drainExistingTerminalSessionQueue,
  enqueueExistingTerminalRef,
  enqueueExistingTerminalSession,
} from "../../shell/src/lib/provider-terminal-session.js";
import { expectRenderedIcon } from "../helpers/rendered-icon";

function normalizeCssColor(color: string) {
  const element = document.createElement("div");
  element.style.background = color;
  return element.style.background;
}

const expectedDarkTerminalBackground = normalizeCssColor(getTerminalThemePreset("dark").background);
import { drainTerminalLaunchQueue, enqueueTerminalLaunch } from "../../shell/src/lib/terminal-launch.js";

class ResizeObserverMock {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function tab(id = TAB_ID, name = "Shell", cwd = "projects") {
  return {
    id,
    internalName: `mt_${id.slice(3)}`,
    zellijTabId: id === TAB_ID ? 1 : 2,
    zellijPaneId: id === TAB_ID ? 11 : 12,
    name,
    cwd,
    status: "running",
    revision: 1,
    createdAt: "2026-08-11T00:00:00.000Z",
    updatedAt: "2026-08-11T00:00:00.000Z",
  };
}

function workspace(tabs = [tab()], projectId?: string) {
  return {
    id: WORKSPACE_ID,
    scope: projectId ? "project" : "main",
    ...(projectId ? { projectId } : {}),
    internalName: "zw_00000000000000000000000000000001",
    canonicalSize: { cols: 120, rows: 40 },
    status: "running",
    revision: 1,
    tabs,
    createdAt: "2026-08-11T00:00:00.000Z",
    updatedAt: "2026-08-11T00:00:00.000Z",
  };
}

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const HERDR_WORKSPACE_ID = "tws_00000000000000000000006865726472";
const HERDR_TAB_ID = `tt_${"9".repeat(32)}`;
const DESKTOP_DEVICE_ID = "a5".repeat(32);
const DESKTOP_MACHINE = {
  deviceId: DESKTOP_DEVICE_ID, name: "Studio Mac", revision: 1, state: "online",
  lastSeenAt: "2026-11-25T10:00:00.000Z",
};

function herdrList(tabIds: string[]): Response {
  return new Response(JSON.stringify({
    available: true,
    status: "ready",
    sessions: tabIds.map((tabId, index) => ({ id: `t${index + 1}`, tabId, title: "claude", status: "working" })),
  }));
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("TerminalApp workspace contract", () => {
  beforeEach(() => {
    paneGridSpy.mockReset();
    window.sessionStorage.clear();
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", ResizeObserverMock as unknown as typeof ResizeObserver);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace()] });
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json(init?.method === "PUT" ? { ok: true } : {});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    }));
  });

  afterEach(() => {
    // Unmount while this test's fetch stub and fake timers are still installed,
    // so unmount work cannot reach the next test's stub.
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not show a routine confirmations entry in hosted Web Terminal", async () => {
    render(<TerminalApp initialSessionId={REF_KEY} />);
    await settle();

    expect(screen.getByTestId("terminal-pane-grid")).toBeTruthy();
    expect(screen.queryByText("Routine confirmations")).toBeNull();
  });

  it("shows a plain reporter tab working in the Canvas sidebar", () => {
    const shell: ShellSessionSummary = { name: REF_KEY, subtitle: "agent-a", workspaceId: WORKSPACE_ID,
      tabId: TAB_ID, revision: 1, workspaceRevision: 1, status: "active", agentVisualStatus: "running" };
    render(<ShellSessionGroup label="Active" shells={[shell]} expanded foreground
      deletingShellNames={[]} selectedShellName={null}
      onOpen={vi.fn()} onToggle={vi.fn()} onPin={vi.fn()} onRename={vi.fn(async () => true)}
      onDelete={vi.fn()} draggingShellName={null} dragOverShellName={null}
      onDragStart={vi.fn()} onDragOver={vi.fn()} onDrop={vi.fn()} onDragEnd={vi.fn()} />);
    expect(screen.getByTestId(`terminal-session-status-${REF_KEY}`).getAttribute("title")).toBe("Working");
  });

  it("renders whole-project sharing in the web project group", () => {
    const projectShell: ShellSessionSummary = {
      name: REF_KEY,
      workspaceId: WORKSPACE_ID,
      tabId: TAB_ID,
      revision: 1,
      workspaceRevision: 1,
      projectId: "proj_alpha",
      project: "proj_alpha",
      status: "active",
    };
    render(<ShellSessionGroup label="Active" shells={[projectShell]} expanded foreground
      deletingShellNames={[]} selectedShellName={null}
      onOpen={vi.fn()} onToggle={vi.fn()} onPin={vi.fn()} onRename={vi.fn(async () => true)}
      onDelete={vi.fn()} draggingShellName={null} dragOverShellName={null}
      onDragStart={vi.fn()} onDragOver={vi.fn()} onDrop={vi.fn()} onDragEnd={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Share project proj_alpha" })).toBeTruthy();
  });

  it("locks an already-open menu and rename editor during deletion, then recovers on failure", () => {
    const props = {
      label: "Active" as const,
      shells: [{ name: REF_KEY, subtitle: "Shell", workspaceId: WORKSPACE_ID, tabId: TAB_ID,
        revision: 1, workspaceRevision: 1, status: "active" as const }],
      expanded: true, foreground: true, selectedShellName: null,
      onOpen: vi.fn(), onToggle: vi.fn(), onPin: vi.fn(), onRename: vi.fn(async () => true),
      onDelete: vi.fn(), draggingShellName: null, dragOverShellName: null,
      onDragStart: vi.fn(), onDragOver: vi.fn(), onDrop: vi.fn(), onDragEnd: vi.fn(),
    };
    const view = render(<ShellSessionGroup {...props} deletingShellNames={[]} />);
    fireEvent.mouseEnter(screen.getByTestId(`terminal-session-card-${REF_KEY}`));
    fireEvent.click(screen.getByLabelText("More actions for Shell"));
    view.rerender(<ShellSessionGroup {...props} deletingShellNames={[REF_KEY]} />);
    for (const item of screen.getAllByRole("menuitem")) {
      expect((item as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(item);
    }
    expect(props.onPin).not.toHaveBeenCalled();
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(props.onDelete).not.toHaveBeenCalled();
    view.rerender(<ShellSessionGroup {...props} deletingShellNames={[]} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin", exact: true }));
    expect(props.onPin).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText("Rename Shell"));
    const input = screen.getByRole("textbox", { name: "Session name for Shell" });
    fireEvent.change(input, { target: { value: "Renamed" } });
    view.rerender(<ShellSessionGroup {...props} deletingShellNames={[REF_KEY]} />);
    expect((input as HTMLInputElement).disabled).toBe(true);
    fireEvent.blur(input);
    expect(props.onRename).not.toHaveBeenCalled();
    view.rerender(<ShellSessionGroup {...props} deletingShellNames={[]} />);
    expect((input as HTMLInputElement).disabled).toBe(false);
  });

  it("opens a canvas-provided TerminalRef without creating another tab", async () => {
    render(<TerminalApp initialSessionId={REF_KEY} />);
    await settle();

    const props = paneGridSpy.mock.lastCall?.[0] as { paneTree: { sessionId?: string } };
    expect(props.paneTree.sessionId).toBe(REF_KEY);
    expect(vi.mocked(fetch).mock.calls.some(([input, init]) => String(input).includes("/tabs") && init?.method === "POST")).toBe(false);
  });

  it("keeps a pending deletion visible and ignores an older list after confirmation", async () => {
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    let confirm!: (response: Response) => void;
    let stale!: (response: Response) => void;
    let delayList = false, deleted = false;
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (init?.method === "DELETE") return new Promise<Response>((resolve) => { confirm = resolve; });
      if (String(input).endsWith("/api/terminal/workspaces")) {
        if (delayList) { delayList = false; return new Promise<Response>((resolve) => { stale = resolve; }); }
        return Promise.resolve(json({ workspaces: [workspace(deleted ? [] : [tab()])] }));
      }
      return fallback(input, init);
    });
    render(<TerminalApp initialSessionId={REF_KEY} />); await settle();
    fireEvent.mouseEnter(screen.getByTestId(`terminal-session-card-${REF_KEY}`));
    fireEvent.click(screen.getByRole("button", { name: "More actions for Shell" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close" })); await settle();
    fireEvent.click(screen.getByRole("button", { name: "Delete", exact: true })); await settle();
    expect(screen.getByTestId(`terminal-session-card-${REF_KEY}`)).toBeTruthy();
    expect(screen.getByText("Deleting…")).toBeTruthy();
    for (const name of ["Open Shell", "Rename Shell", "More actions for Shell", "Drag Shell session"]) {
      expect((screen.getByLabelText(name, { exact: true }) as HTMLButtonElement).disabled).toBe(true);
    }
    delayList = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh sessions" })); await settle();
    deleted = true; confirm(json({ ok: true })); await settle();
    expect(screen.queryByTestId(`terminal-session-card-${REF_KEY}`)).toBeNull();
    stale(json({ workspaces: [workspace()] })); await settle();
    expect(screen.queryByTestId(`terminal-session-card-${REF_KEY}`)).toBeNull();
  });

  it("loads sidebar rows from workspace tabs", async () => {
    render(<TerminalApp initialSessionId={REF_KEY} />);
    await settle();

    expect(screen.getByTestId(`terminal-session-card-${REF_KEY}`)).toBeTruthy();
    expect(screen.getByText("Shell")).toBeTruthy();
  });

  it("keeps duplicate display names distinct through stable tab ids", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace([tab(), tab(SECOND_TAB_ID)])] });
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json({});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      return json({});
    });
    render(<TerminalApp initialSessionId={REF_KEY} />);
    await settle();

    expect(screen.getByTestId(`terminal-session-card-${WORKSPACE_ID}:${TAB_ID}`)).toBeTruthy();
    expect(screen.getByTestId(`terminal-session-card-${WORKSPACE_ID}:${SECOND_TAB_ID}`)).toBeTruthy();
  });

  it("renders 23 idle tabs without a client-side tab ceiling", async () => {
    const tabs = Array.from({ length: 23 }, (_, index) => tab(`tt_${(index + 1).toString(16).padStart(32, "0")}`, `Shell ${index + 1}`));
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace(tabs)] });
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json({});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      return json({});
    });
    render(<TerminalApp initialSessionId={`${WORKSPACE_ID}:${tabs[0]!.id}`} />);
    await settle();

    expect(screen.getAllByTestId(/terminal-session-card-/)).toHaveLength(23);
  });

  it("uses soft terminal sizing on mobile", async () => {
    render(<TerminalApp initialSessionId={REF_KEY} mobile />);
    await settle();
    expect((paneGridSpy.mock.lastCall?.[0] as { allowRemoteResize?: boolean }).allowRemoteResize).toBe(false);
  });

  it("allows desktop panes to participate in canonical sizing", async () => {
    render(<TerminalApp initialSessionId={REF_KEY} />);
    await settle();
    expect((paneGridSpy.mock.lastCall?.[0] as { allowRemoteResize?: boolean }).allowRemoteResize).toBe(true);
  });

  it("uses the canonical focused-session name instead of a stale saved pane heading", async () => {
    let name = "agent-a";
    let unavailable = false;
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) {
        return unavailable ? json({}, 503) : json({ workspaces: [workspace([
          tab(TAB_ID, name), tab(SECOND_TAB_ID, "agent-b"),
        ])] });
      }
      if (url.endsWith("/api/terminal/layout") && !init?.method) return json({
        activeTabId: "saved-tab", sidebarOpen: true,
        tabs: [{ id: "saved-tab", label: "azure-drift", paneTree: {
          type: "pane", id: "saved-pane", cwd: "projects", sessionId: REF_KEY,
        } }],
      });
      return fallback(input, init);
    });
    render(<TerminalApp desktopParity />);
    await settle();
    expect((paneGridSpy.mock.lastCall?.[0] as { paneTree: { id: string } }).paneTree.id).toBe("saved-pane");
    expect(screen.getByRole("heading", { level: 2, name: "agent-a" })).toBeTruthy();

    name = "agent-a-renamed";
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByRole("heading", { level: 2, name })).toBeTruthy();
    expect((paneGridSpy.mock.lastCall?.[0] as { paneTree: { sessionId: string } }).paneTree.sessionId).toBe(REF_KEY);
    fireEvent.click(screen.getByRole("button", { name: `Open ${REF_KEY}` }));
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    await settle();
    const save = vi.mocked(fetch).mock.calls.find(([input, init]) =>
      String(input).endsWith("/api/terminal/layout") && init?.method === "PUT");
    expect(JSON.parse(String(save?.[1]?.body)).tabs[0].label).toBe("azure-drift");

    unavailable = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByRole("heading", { level: 2, name })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: `Open ${WORKSPACE_ID}:${SECOND_TAB_ID}` }));
    await settle();
    expect(screen.getByRole("heading", { level: 2, name: "agent-b" })).toBeTruthy();
    expect((paneGridSpy.mock.lastCall?.[0] as { paneTree: { sessionId: string } }).paneTree.sessionId).toBe(`${WORKSPACE_ID}:${SECOND_TAB_ID}`);
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("follows focus between restored split panes without replacing their attachment tree", async () => {
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace([
        tab(TAB_ID, "agent-a"), tab(SECOND_TAB_ID, "agent-b"),
      ])] });
      if (url.endsWith("/api/terminal/layout") && !init?.method) return json({
        activeTabId: "saved-tab", sidebarOpen: true,
        tabs: [{ id: "saved-tab", label: "azure-drift", paneTree: {
          type: "split", direction: "horizontal", ratio: 0.5, children: [
            { type: "pane", id: "left-pane", cwd: "projects", sessionId: REF_KEY },
            { type: "pane", id: "right-pane", cwd: "projects", sessionId: `${WORKSPACE_ID}:${SECOND_TAB_ID}` },
          ],
        } }],
      });
      return fallback(input, init);
    });
    render(<TerminalApp desktopParity />);
    await settle();
    const paneProps = paneGridSpy.mock.lastCall?.[0] as {
      paneTree: unknown; onFocusPane: (id: string) => void;
    };
    expect(paneProps.paneTree).toMatchObject({ type: "split", children: [{ id: "left-pane" }, { id: "right-pane" }] });
    expect(screen.getByRole("heading", { level: 2, name: "agent-a" })).toBeTruthy();
    act(() => paneProps.onFocusPane("right-pane"));
    await settle();
    expect(screen.getByRole("heading", { level: 2, name: "agent-b" })).toBeTruthy();
    expect((paneGridSpy.mock.lastCall?.[0] as { paneTree: unknown }).paneTree).toBe(paneProps.paneTree);
    act(() => paneProps.onFocusPane("left-pane"));
    await settle();
    expect(screen.getByRole("heading", { level: 2, name: "agent-a" })).toBeTruthy();
    expect((paneGridSpy.mock.lastCall?.[0] as { paneTree: unknown }).paneTree).toBe(paneProps.paneTree);
  });

  it("keeps the first created Desktop shell visible before inventory polling catches up", async () => {
    let listed = false;
    let createdName = "";
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: listed
        ? [workspace([tab(SECOND_TAB_ID, createdName)])] : [] });
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace: workspace([]) });
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
        createdName = JSON.parse(String(init.body)).name;
        return json({ tab: tab(SECOND_TAB_ID, createdName) }, 201);
      }
      return fallback(input, init);
    });
    render(<TerminalApp desktopParity />);
    await settle();
    expect(screen.getByText("No shell sessions yet")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "New shell session" })[0]!);
    await settle();
    expect(screen.queryByText("No shell sessions yet")).toBeNull();
    const tree = (paneGridSpy.mock.lastCall?.[0] as { paneTree: { sessionId: string } }).paneTree;
    expect(tree.sessionId).toBe(`${WORKSPACE_ID}:${SECOND_TAB_ID}`);
    listed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByRole("heading", { level: 2, name: createdName })).toBeTruthy();
    expect((paneGridSpy.mock.lastCall?.[0] as { paneTree: unknown }).paneTree).toBe(tree);
  });

  // Fault detected (Greptile on #3299): moving focus to another shell before the next
  // inventory poll re-reported the sidebar's stale empty count, so Web Desktop replaced the
  // live panes with "No shell sessions yet" until polling caught up.
  it("keeps new Desktop shells visible when focus moves before inventory catches up", async () => {
    const created = [SECOND_TAB_ID, TAB_ID];
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [] });
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace: workspace([]) });
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
        return json({ tab: tab(created.shift()!, JSON.parse(String(init.body)).name) }, 201);
      }
      return fallback(input, init);
    });
    render(<TerminalApp desktopParity />);
    await settle();
    fireEvent.click(screen.getAllByRole("button", { name: "New shell session" })[0]!);
    await settle();
    fireEvent.keyDown(screen.getByRole("application", { name: "Terminal" }), { key: "t", ctrlKey: true, shiftKey: true });
    await settle();
    expect((paneGridSpy.mock.lastCall?.[0] as { paneTree: { sessionId: string } }).paneTree.sessionId).toBe(`${WORKSPACE_ID}:${TAB_ID}`);
    expect(screen.queryByText("No shell sessions yet")).toBeNull();
  });

  // Fault detected (Greptile on #3530): with no Matrix tabs, Web Desktop hid the whole
  // sidebar behind its empty view, so existing Herdr sessions could not be opened.
  it("shows Herdr sessions on Web Desktop when there are no Matrix tabs", async () => {
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [] });
      if (url.endsWith("/api/terminal/herdr")) return herdrList([HERDR_TAB_ID]);
      return fallback(input, init);
    });
    render(<TerminalApp desktopParity />);
    await settle();
    await settle();
    expect(screen.queryByText("No shell sessions yet")).toBeNull();
    expect(screen.getByRole("button", { name: "Open claude" })).toBeTruthy();
  });

  // Fault detected (ENG-574 live check): with no Matrix tabs, Web Desktop hid the sidebar
  // behind its empty view, so a linked desktop's terminals could not be started or opened.
  it("shows a linked desktop on Web Desktop when there are no Matrix tabs", async () => {
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [] });
      if (url.endsWith("/api/desktop-link/machines")) return new Response(JSON.stringify({ machineId: "4ab40e59-2f6e-4715-8d58-61b010b1cb14", machines: [DESKTOP_MACHINE] }));
      if (url.endsWith(`/api/desktop-link/machines/${DESKTOP_DEVICE_ID}/terminals`)) return new Response(JSON.stringify({ sessions: [] }));
      return fallback(input, init);
    });
    render(<TerminalApp desktopParity />);
    for (let turn = 0; turn < 8; turn += 1) await settle();
    expect(screen.queryByText("No shell sessions yet")).toBeNull();
    expect(screen.getByRole("region", { name: "Desktops" })).toBeTruthy();
  });

  // Fault detected (ENG-574 live check): while this computer's shell list was unavailable,
  // an open desktop terminal was listed again as a local shell named by its raw workspace id.
  it("never lists a linked desktop's open terminal as one of this computer's shells", async () => {
    const desktopRef = `${desktopLinkWorkspaceId(DESKTOP_DEVICE_ID)}:${SECOND_TAB_ID}`;
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ error: "Terminal operation failed" }, 503);
      if (url.endsWith("/api/terminal/layout") && !init?.method) return json({
        activeTabId: "saved-tab", sidebarOpen: true,
        tabs: [{ id: "saved-tab", label: "mac", paneTree: { type: "pane", id: "p1", cwd: "~", sessionId: desktopRef } }],
      });
      return fallback(input, init);
    });
    const { container } = render(<TerminalApp desktopParity />);
    for (let turn = 0; turn < 8; turn += 1) await settle();
    expect(container.textContent).not.toContain(desktopLinkWorkspaceId(DESKTOP_DEVICE_ID));
  });

  it("keeps an inactive linked tab after a refused close and removes it after a confirmed retry", async () => {
    const workspaceId = desktopLinkWorkspaceId(DESKTOP_DEVICE_ID);
    const desktopRef = `${workspaceId}:${SECOND_TAB_ID}`;
    const endpoint = `/api/desktop-link/machines/${DESKTOP_DEVICE_ID}/terminals`;
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    const close = vi.fn<() => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ error: "denied" }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/layout") && !init?.method) return json({
        activeTabId: "local-tab", sidebarOpen: true,
        tabs: [
          { id: "local-tab", label: "Local shell", paneTree: { type: "pane", id: "p1", cwd: "~", sessionId: REF_KEY } },
          { id: "linked-tab", label: "Mac shell", paneTree: { type: "pane", id: "p2", cwd: "~", sessionId: desktopRef } },
        ],
      });
      if (url.endsWith("/api/desktop-link/machines")) return Response.json({
        machineId: "4ab40e59-2f6e-4715-8d58-61b010b1cb14", machines: [DESKTOP_MACHINE],
      });
      if (url.endsWith(endpoint)) return Response.json({
        workspaceId, sessions: [{ id: "t2", tabId: SECOND_TAB_ID, title: "Mac shell", status: null }],
      });
      if (url.endsWith(`${endpoint}/t2/selected?tabId=${SECOND_TAB_ID}`) && init?.method === "DELETE") return close();
      return fallback(input, init);
    });
    document.documentElement.setAttribute("data-theme-style", "win11");
    try {
      render(<TerminalApp />);
      for (let turn = 0; turn < 8; turn += 1) await settle();
      expect(screen.getByRole("tab", { name: "Local shell" }).getAttribute("aria-selected")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Close Mac shell", exact: true }));
      for (let turn = 0; turn < 6; turn += 1) await settle();
      expect(close).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("tab", { name: "Mac shell" })).toBeTruthy();
      expect(screen.getByText("Could not close the linked terminal. Try again.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close Mac shell", exact: true }));
      for (let turn = 0; turn < 6; turn += 1) await settle();
      expect(close).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("tab", { name: "Mac shell" })).toBeNull();
      expect(screen.getByRole("tab", { name: "Local shell" }).getAttribute("aria-selected")).toBe("true");
    } finally {
      document.documentElement.removeAttribute("data-theme-style");
    }
  });

  it("closes another linked tab while the first is waiting and deduplicates repeated clicks", async () => {
    const workspaceId = desktopLinkWorkspaceId(DESKTOP_DEVICE_ID);
    const endpoint = `/api/desktop-link/machines/${DESKTOP_DEVICE_ID}/terminals`;
    const sessions = [
      { id: "t2", tabId: SECOND_TAB_ID, title: "First Mac shell", status: null },
      { id: "t3", tabId: THIRD_TAB_ID, title: "Second Mac shell", status: null },
    ];
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    let allowFirst!: (response: Response) => void;
    const first = new Promise<Response>(resolve => { allowFirst = resolve; });
    const closeFirst = vi.fn(() => first);
    const closeSecond = vi.fn(() => Response.json({ ok: true }));
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/layout") && !init?.method) return json({
        activeTabId: "local-tab", sidebarOpen: true,
        tabs: [
          { id: "local-tab", label: "Local shell", paneTree: { type: "pane", id: "p1", cwd: "~", sessionId: REF_KEY } },
          ...sessions.map(({ id, title, tabId }) => ({
            id, label: title, paneTree: { type: "pane", id: `pane-${id}`, cwd: "~", sessionId: `${workspaceId}:${tabId}` },
          })),
        ],
      });
      if (url.endsWith("/api/desktop-link/machines")) return Response.json({
        machineId: "4ab40e59-2f6e-4715-8d58-61b010b1cb14", machines: [DESKTOP_MACHINE],
      });
      if (url.endsWith(endpoint)) return Response.json({ workspaceId, sessions });
      if (url.endsWith(`${endpoint}/t2/selected?tabId=${SECOND_TAB_ID}`) && init?.method === "DELETE") return closeFirst();
      if (url.endsWith(`${endpoint}/t3/selected?tabId=${THIRD_TAB_ID}`) && init?.method === "DELETE") return closeSecond();
      return fallback(input, init);
    });
    document.documentElement.setAttribute("data-theme-style", "win11");
    try {
      render(<TerminalApp />);
      for (let turn = 0; turn < 8; turn += 1) await settle();
      const firstClose = screen.getByRole("button", { name: "Close First Mac shell", exact: true });
      fireEvent.click(firstClose);
      fireEvent.click(firstClose);
      fireEvent.click(screen.getByRole("button", { name: "Close Second Mac shell", exact: true }));
      for (let turn = 0; turn < 6; turn += 1) await settle();
      expect(closeFirst).toHaveBeenCalledTimes(1);
      expect(closeSecond).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("tab", { name: "Second Mac shell" })).toBeNull();
      expect(screen.getByRole("tab", { name: "First Mac shell" })).toBeTruthy();
      await act(async () => allowFirst(Response.json({ ok: true })));
      expect(screen.queryByRole("tab", { name: "First Mac shell" })).toBeNull();
    } finally {
      document.documentElement.removeAttribute("data-theme-style");
    }
  });

  it("dismisses an ended linked tab without deleting when the exact desktop lists no matching terminal", async () => {
    const workspaceId = desktopLinkWorkspaceId(DESKTOP_DEVICE_ID);
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/layout") && !init?.method) return json({
        activeTabId: "local-tab", sidebarOpen: true,
        tabs: [
          { id: "local-tab", label: "Local shell", paneTree: { type: "pane", id: "p1", cwd: "~", sessionId: REF_KEY } },
          { id: "linked-tab", label: "Mac shell", paneTree: { type: "pane", id: "p2", cwd: "~", sessionId: `${workspaceId}:${SECOND_TAB_ID}` } },
        ],
      });
      if (url.endsWith("/api/desktop-link/machines")) return Response.json({
        machineId: "4ab40e59-2f6e-4715-8d58-61b010b1cb14", machines: [DESKTOP_MACHINE],
      });
      if (url.endsWith(`/api/desktop-link/machines/${DESKTOP_DEVICE_ID}/terminals`)) return Response.json({
        workspaceId, sessions: [{ id: "t3", tabId: THIRD_TAB_ID, title: "Other Mac shell", status: null }],
      });
      return fallback(input, init);
    });
    document.documentElement.setAttribute("data-theme-style", "win11");
    try {
      render(<TerminalApp />);
      for (let turn = 0; turn < 8; turn += 1) await settle();
      fireEvent.click(screen.getByRole("button", { name: "Close Mac shell", exact: true }));
      for (let turn = 0; turn < 6; turn += 1) await settle();
      expect(screen.queryByRole("tab", { name: "Mac shell" })).toBeNull();
      expect(screen.queryByText("Could not close the linked terminal. Try again.")).toBeNull();
      expect(screen.getByRole("tab", { name: "Local shell" }).getAttribute("aria-selected")).toBe("true");
      expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    } finally {
      document.documentElement.removeAttribute("data-theme-style");
    }
  });

  it.each([
    "different workspace",
    "ambiguous desktop",
    "duplicate terminal",
    "offline inventory",
    "missing inventory route",
    "capped inventory",
  ])("cannot infer a linked terminal has ended with %s", async (failure) => {
    const workspaceId = desktopLinkWorkspaceId(DESKTOP_DEVICE_ID);
    const terminal = { id: "t2", tabId: SECOND_TAB_ID, title: "Mac shell", status: null };
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/desktop-link/machines")) return Response.json({
        machineId: "4ab40e59-2f6e-4715-8d58-61b010b1cb14",
        machines: failure === "ambiguous desktop"
          ? [DESKTOP_MACHINE, { ...DESKTOP_MACHINE, deviceId: DESKTOP_DEVICE_ID.slice(0, 16) + "0".repeat(48) }]
          : [DESKTOP_MACHINE],
      });
      if (url.endsWith(`/api/desktop-link/machines/${DESKTOP_DEVICE_ID}/terminals`)) {
        if (failure === "offline inventory") return Response.json({ error: "desktop_offline" }, { status: 503 });
        if (failure === "missing inventory route") return Response.json({}, { status: 404 });
        let sessions: Array<typeof terminal> = [];
        if (failure === "duplicate terminal") sessions = [terminal, { ...terminal, id: "t3" }];
        if (failure === "capped inventory") sessions = Array.from({ length: HERDR_SESSION_LIST_MAX }, (_, index) => ({
          ...terminal,
          id: `t${index + 10}`,
          tabId: `tt_${(index + 10).toString(16).padStart(32, "0")}`,
        }));
        return Response.json({ workspaceId: failure === "different workspace" ? WORKSPACE_ID : workspaceId, sessions });
      }
      return fallback(input, init);
    });
    await expect(closeLinkedWebTerminal("", { workspaceId, tabId: SECOND_TAB_ID })).rejects.toThrow();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("creates a tab under the ensured workspace", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace()] });
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace: workspace() });
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") return json({ tab: tab(SECOND_TAB_ID, "Terminal") }, 201);
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json({});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });
    render(<TerminalApp initialSessionId={REF_KEY} desktopParity />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "New shell session" }));
    await settle();

    const createCall = vi.mocked(fetch).mock.calls.find(([input, init]) => (
      String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`)
      && init?.method === "POST"
    ));
    expect(createCall).toBeDefined();
    const requestBody = JSON.parse(String(createCall?.[1]?.body)) as { name: string };
    expect(requestBody).toMatchObject({
      name: expect.stringMatching(/^[a-z]+-[a-z]+$/),
    });
    expect(screen.queryByText(requestBody.name)).not.toBeNull();
  });

  it("creates queued runtime launches as canonical workspace tabs", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace()] });
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace: workspace() });
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
        return json({ tab: tab(SECOND_TAB_ID, "Claude login") }, 201);
      }
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json({});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });
    render(<TerminalApp initialSessionId={REF_KEY} launchTargetId="runtime-settings" />);
    await settle();

    await act(async () => {
      enqueueTerminalLaunch("claude-login", "runtime-settings");
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const createRequest = vi.mocked(fetch).mock.calls.find(([input, init]) => (
      String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST"
    ));
    expect(JSON.parse(String(createRequest?.[1]?.body))).toMatchObject({
      tabId: expect.stringMatching(/^tt_[0-9a-f]{32}$/),
      name: "Claude login",
      cwd: "projects",
      command: ["sh", "-lc", "claude"],
    });
    const props = paneGridSpy.mock.lastCall?.[0] as { paneTree: { sessionId?: string } };
    expect(props.paneTree.sessionId).toBe(`${WORKSPACE_ID}:${SECOND_TAB_ID}`);
  });

  it("retries an ambiguous queued launch with the same canonical tab id", async () => {
    let createAttempts = 0;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace()] });
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace: workspace() });
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
        createAttempts += 1;
        if (createAttempts === 1) throw new DOMException("timed out", "TimeoutError");
        return json({ tab: tab(SECOND_TAB_ID, "Claude login") }, 201);
      }
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json({});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });
    render(<TerminalApp initialSessionId={REF_KEY} launchTargetId="runtime-settings" />);
    await settle();

    await act(async () => {
      enqueueTerminalLaunch("claude-login", "runtime-settings");
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const bodies = vi.mocked(fetch).mock.calls
      .filter(([input, init]) => String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)) as { tabId: string });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.tabId).toMatch(/^tt_[0-9a-f]{32}$/);
    expect(bodies[1]?.tabId).toBe(bodies[0]?.tabId);
  });

  it("keeps a queued runtime launch when workspace creation fails", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace()] });
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({}, 503);
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json({});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });
    render(<TerminalApp initialSessionId={REF_KEY} launchTargetId="runtime-settings" />);
    await settle();

    await act(async () => {
      enqueueTerminalLaunch("claude-login", "runtime-settings");
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(drainTerminalLaunchQueue("runtime-settings").map((launch) => launch.action)).toEqual([
      "claude-login",
    ]);
  });

  it("hands off a queued command that finishes creating after unmount without deleting or rerunning it", async () => {
    let resolveTabResponse: ((response: Response) => void) | undefined;
    const tabResponse = new Promise<Response>((resolve) => {
      resolveTabResponse = resolve;
    });
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace()] });
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace: workspace() });
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
        return tabResponse;
      }
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json({});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });
    const view = render(<TerminalApp initialSessionId={REF_KEY} launchTargetId="runtime-settings" />);
    await settle();

    await act(async () => {
      enqueueTerminalLaunch("claude-login", "runtime-settings");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`))).toBe(true);
    view.unmount();

    await act(async () => {
      resolveTabResponse?.(json({ tab: tab(SECOND_TAB_ID, "Claude login") }, 201));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(drainTerminalLaunchQueue("runtime-settings")).toEqual([]);
    await expect(drainExistingTerminalSessionQueue(undefined, {
      fetcher: async () => new Response(JSON.stringify({
        workspaces: [workspace([tab(), tab(SECOND_TAB_ID, "Claude login")])],
      }), {
        headers: { "Content-Type": "application/json" },
      }),
    })).resolves.toEqual([`${WORKSPACE_ID}:${SECOND_TAB_ID}`]);
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => (
      String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`)
      && init?.method === "POST"
    ))).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.some(([input, init]) => (
      String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${SECOND_TAB_ID}`)
      && init?.method === "DELETE"
    ))).toBe(false);
  });

  it("hands off a late-created launch when storage persistence fails", async () => {
    let resolveTabResponse: ((response: Response) => void) | undefined;
    const tabResponse = new Promise<Response>((resolve) => {
      resolveTabResponse = resolve;
    });
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace()] });
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace: workspace() });
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
        return tabResponse;
      }
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json({});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });
    const view = render(<TerminalApp initialSessionId={REF_KEY} launchTargetId="runtime-settings" />);
    await settle();

    await act(async () => {
      enqueueTerminalLaunch("claude-login", "runtime-settings");
      await Promise.resolve();
      await Promise.resolve();
    });
    view.unmount();
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage unavailable", "SecurityError");
    });

    await act(async () => {
      resolveTabResponse?.(json({ tab: tab(SECOND_TAB_ID, "Claude login") }, 201));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    setItem.mockRestore();

    expect(drainTerminalLaunchQueue("runtime-settings")).toEqual([]);
    await expect(drainExistingTerminalSessionQueue(undefined, {
      fetcher: async () => new Response(JSON.stringify({
        workspaces: [workspace([tab(), tab(SECOND_TAB_ID, "Claude login")])],
      }), {
        headers: { "Content-Type": "application/json" },
      }),
    })).resolves.toEqual([`${WORKSPACE_ID}:${SECOND_TAB_ID}`]);
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => (
      String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`)
      && init?.method === "POST"
    ))).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.some(([input, init]) => (
      String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${SECOND_TAB_ID}`)
      && init?.method === "DELETE"
    ))).toBe(false);
  });

  it("restores a canonical handoff when its receiving terminal unmounts during discovery", async () => {
    const view = render(<TerminalApp initialSessionId={REF_KEY} launchTargetId="runtime-settings" />);
    await settle();
    let resolveDiscovery: ((response: Response) => void) | undefined;
    const discovery = new Promise<Response>((resolve) => { resolveDiscovery = resolve; });
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return discovery;
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.includes("/api/terminal/layout")) return json({});
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });

    enqueueExistingTerminalRef(`${WORKSPACE_ID}:${SECOND_TAB_ID}`, "runtime-settings");
    await act(async () => { await Promise.resolve(); });
    view.unmount();
    await act(async () => {
      resolveDiscovery?.(Response.json({ workspaces: [workspace([tab(), tab(SECOND_TAB_ID)])] }));
      await Promise.resolve();
      await Promise.resolve();
    });

    await expect(drainExistingTerminalSessionQueue(undefined, {
      fetcher: async () => Response.json({ workspaces: [workspace([tab(), tab(SECOND_TAB_ID)])] }),
    })).resolves.toEqual([`${WORKSPACE_ID}:${SECOND_TAB_ID}`]);
  });

  it("never calls a retired terminal session route", async () => {
    render(<TerminalApp initialSessionId={REF_KEY} />);
    await settle();
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes("/api/terminal/sessions"))).toBe(false);
  });

  it("loads and revision-saves only its ID-scoped Terminal window layout", async () => {
    const layoutId = "term-layout_0123456789abcdef0123456789abcdef";
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace([tab(), tab(SECOND_TAB_ID)])] });
      if (url.includes(`/api/terminal/window-layouts/${layoutId}`) && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { layout: unknown };
        return json({ layoutId, revision: 5, layout: body.layout });
      }
      if (url.includes(`/api/terminal/window-layouts/${layoutId}`)) {
        return json({
          layoutId,
          revision: 4,
          layout: {
            activeTabId: "saved-tab",
            sidebarOpen: true,
            tabs: [{
              id: "saved-tab",
              label: "Shell",
              paneTree: { type: "pane", id: "saved-pane", cwd: "projects", sessionId: REF_KEY },
            }],
          },
        });
      }
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });

    render(<TerminalApp layoutId={layoutId} />);
    await settle();
    const paneProps = paneGridSpy.mock.lastCall?.[0] as {
      paneTree: { id: string };
      onSessionAttached: (paneId: string, sessionId: string) => void;
    };
    act(() => paneProps.onSessionAttached(paneProps.paneTree.id, `${WORKSPACE_ID}:${SECOND_TAB_ID}`));
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await Promise.resolve();
    });

    const putCall = vi.mocked(fetch).mock.calls.find(([input, init]) => (
      String(input).includes(`/api/terminal/window-layouts/${layoutId}`) && init?.method === "PUT"
    ));
    expect(JSON.parse(String(putCall?.[1]?.body))).toMatchObject({
      baseRevision: 4,
      layout: {
        activeTabId: "saved-tab",
        tabs: [{ paneTree: { sessionId: `${WORKSPACE_ID}:${SECOND_TAB_ID}` } }],
      },
    });
  });

  it("rebases local workspace refs onto a newer durable layout revision", async () => {
    const layoutId = "term-layout_0123456789abcdef0123456789abcdef";
    let layoutReads = 0;
    let layoutWrites = 0;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace([tab(), tab(SECOND_TAB_ID)])] });
      if (url.includes(`/api/terminal/window-layouts/${layoutId}`) && init?.method === "PUT") {
        layoutWrites += 1;
        if (layoutWrites === 1) return json({ error: "Layout changed elsewhere" }, 409);
        const body = JSON.parse(String(init.body)) as { layout: unknown };
        return json({ layoutId, revision: 6, layout: body.layout });
      }
      if (url.includes(`/api/terminal/window-layouts/${layoutId}`)) {
        layoutReads += 1;
        return json({
          layoutId,
          revision: layoutReads === 1 ? 4 : 5,
          layout: {
            activeTabId: "saved-tab",
            sidebarOpen: layoutReads === 1,
            tabs: [{
              id: "saved-tab",
              label: "Shell",
              paneTree: { type: "pane", id: "saved-pane", cwd: "projects", sessionId: REF_KEY },
            }],
          },
        });
      }
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });

    render(<TerminalApp layoutId={layoutId} />);
    await settle();
    const paneProps = paneGridSpy.mock.lastCall?.[0] as {
      paneTree: { id: string };
      onSessionAttached: (paneId: string, sessionId: string) => void;
    };
    act(() => paneProps.onSessionAttached(paneProps.paneTree.id, `${WORKSPACE_ID}:${SECOND_TAB_ID}`));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    const putCalls = vi.mocked(fetch).mock.calls.filter(([input, init]) => (
      String(input).includes(`/api/terminal/window-layouts/${layoutId}`) && init?.method === "PUT"
    ));
    expect(putCalls).toHaveLength(2);
    expect(JSON.parse(String(putCalls[1]?.[1]?.body))).toMatchObject({
      baseRevision: 5,
      layout: {
        sidebarOpen: false,
        tabs: [{ paneTree: { sessionId: `${WORKSPACE_ID}:${SECOND_TAB_ID}` } }],
      },
    });
  });

  it("does not read or save durable layouts for an ephemeral setup terminal", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace: workspace() });
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
        return json({ tab: tab(SECOND_TAB_ID, "Setup") }, 201);
      }
      return json({});
    });
    const view = render(<TerminalApp persistence="ephemeral" initialCommand="codex" />);
    await settle();
    view.unmount();
    await settle();

    expect(vi.mocked(fetch).mock.calls.map(([input]) => String(input)).filter(url => (
      url.includes("/api/terminal/layout")
      || url.includes("/api/terminal/window-layouts")
      || url.includes("/api/terminal/sessions")
    ))).toEqual([]);
    expect(vi.mocked(fetch).mock.calls).toContainEqual([
      expect.stringContaining(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${SECOND_TAB_ID}`),
      expect.objectContaining({ method: "DELETE", keepalive: true }),
    ]);
  });

  it("recovers a missing durable tab with a replacement workspace tab", async () => {
    const layoutId = "term-layout_0123456789abcdef0123456789abcdef";
    const missingRef = `${WORKSPACE_ID}:${SECOND_TAB_ID}`;
    const replacementRef = `${WORKSPACE_ID}:${THIRD_TAB_ID}`;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace()] });
      if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace: workspace() });
      if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") {
        return json({ tab: tab(THIRD_TAB_ID, "Recovered terminal") }, 201);
      }
      if (url.includes(`/api/terminal/window-layouts/${layoutId}`)) {
        return json({
          layoutId,
          revision: 4,
          layout: {
            activeTabId: "saved-tab",
            sidebarOpen: true,
            tabs: [{
              id: "saved-tab",
              label: "Shell",
              paneTree: { type: "pane", id: "saved-pane", cwd: "projects", sessionId: missingRef },
            }],
          },
        });
      }
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });

    render(<TerminalApp layoutId={layoutId} />);
    await settle();
    const props = paneGridSpy.mock.lastCall?.[0] as {
      paneTree: { sessionId?: string };
      unavailableSessionIds?: string[];
      onRecoverSession?: (sessionId: string, cwd: string) => Promise<boolean>;
    };
    expect(props.unavailableSessionIds).toEqual([missingRef]);

    await act(async () => {
      await expect(props.onRecoverSession?.(missingRef, "projects")).resolves.toBe(true);
    });

    expect(vi.mocked(fetch).mock.calls).toContainEqual([
      expect.stringContaining(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ name: "Recovered terminal", cwd: "projects" }),
      }),
    ]);
    const recoveredProps = paneGridSpy.mock.lastCall?.[0] as {
      paneTree: { sessionId?: string };
      unavailableSessionIds?: string[];
    };
    expect(recoveredProps.paneTree.sessionId).toBe(replacementRef);
    expect(recoveredProps.unavailableSessionIds).toEqual([]);
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes("/api/terminal/sessions"))).toBe(false);
  });

  // Fault detected (Greptile on #3530): saved Herdr panes were checked only against the
  // Matrix workspace list, which never includes them, so every reload showed recovery
  // and recovery created a Matrix tab inside the Herdr workspace.
  it("reconnects a saved Herdr pane that the Herdr list still has", async () => {
    const layoutId = "term-layout_0123456789abcdef0123456789abcdef";
    const liveHerdrRef = `${HERDR_WORKSPACE_ID}:${HERDR_TAB_ID}`;
    const goneHerdrRef = `${HERDR_WORKSPACE_ID}:tt_${"8".repeat(32)}`;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace()] });
      if (url.endsWith("/api/terminal/herdr")) return herdrList([HERDR_TAB_ID]);
      if (url.includes(`/api/terminal/window-layouts/${layoutId}`)) {
        return json({
          layoutId,
          revision: 4,
          layout: {
            activeTabId: "saved-tab",
            sidebarOpen: true,
            tabs: [{
              id: "saved-tab",
              label: "Shell",
              paneTree: {
                type: "split", id: "split", direction: "horizontal", ratio: 0.5,
                children: [
                  { type: "pane", id: "live-pane", cwd: "~", sessionId: liveHerdrRef },
                  { type: "pane", id: "gone-pane", cwd: "~", sessionId: goneHerdrRef },
                ],
              },
            }],
          },
        });
      }
      if (url.endsWith("/api/terminal/preferences")) return json({ preferences: {} });
      if (url.endsWith("/api/agents")) return json({ agents: [] });
      if (url.endsWith("/api/files/tree")) return json([]);
      return json({});
    });

    render(<TerminalApp layoutId={layoutId} />);
    await settle();
    await settle();
    const props = paneGridSpy.mock.lastCall?.[0] as {
      unavailableSessionIds?: string[];
      onRecoverSession?: (sessionId: string, cwd: string) => Promise<boolean>;
    };
    expect(props.unavailableSessionIds).toEqual([goneHerdrRef]);

    await act(async () => {
      await expect(props.onRecoverSession?.(goneHerdrRef, "~")).resolves.toBe(false);
    });

    // A live Herdr pane whose terminal later ends shows the same ended state.
    await act(async () => {
      (props as { onSessionEnded?: (sessionId: string) => void }).onSessionEnded?.(liveHerdrRef);
      (props as { onSessionEnded?: (sessionId: string) => void }).onSessionEnded?.(REF_KEY);
    });
    const endedProps = paneGridSpy.mock.lastCall?.[0] as { unavailableSessionIds?: string[] };
    expect(endedProps.unavailableSessionIds).toEqual([goneHerdrRef, liveHerdrRef]);
    expect(vi.mocked(fetch).mock.calls.some(([input, init]) => (
      String(input).includes(`/api/terminal/workspaces/${HERDR_WORKSPACE_ID}/tabs`) && init?.method === "POST"
    ))).toBe(false);
  });
});
