// @vitest-environment jsdom
// Herdr panes in Studio terminal tabs (spec 2706 "Panes", Figma 3b.1): ⌘D / ⌘⇧D split the focused terminal
// with a new one on the same computer, as client-side panes (never the computer's Zellij panes). Fault
// detected: a Studio terminal had no pane host, so its split keys went to the computer's retired pane route
// (or were disabled for This Mac / Herdr terminals) and nothing happened.
import React from "react";
import { browseSessionTree } from "../studio/browse-session-tree";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseCurrentLocalFolder } from "./studio-folder-browser-fixture";
import type { TerminalPaneAction } from "@matrix-os/contracts";

const paneActions = new Map<string, (action: TerminalPaneAction) => void>();
const flags = vi.hoisted(() => ({ terminalLooks: false }));
const notify = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", async (importOriginal) => ({ ...(await importOriginal<object>()), toast: notify }));

vi.mock("@desktop/renderer/src/features/studio/use-desktop-studio-flags", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDesktopFlagLookup: () => (flag: string) => flag === "studio_v2_terminals" && flags.terminalLooks,
}));

vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({
  default: ({ sessionName, focused, controlsHost, findRequest, onPaneAction, attachManager, paneTheme }: {
    sessionName: string; focused?: boolean; controlsHost?: HTMLElement | null; findRequest?: number;
    onPaneAction?: (action: TerminalPaneAction) => void; attachManager?: unknown; paneTheme?: { background: string };
  }) => {
    if (onPaneAction) paneActions.set(sessionName, onPaneAction);
    return (
      <div data-testid="terminal" data-session={sessionName} data-focused={String(focused)}
        data-controls={controlsHost === undefined ? "floating" : controlsHost ? "header" : "none"}
        data-find={String(findRequest)} data-hosts-panes={String(onPaneAction !== undefined)}
        data-manager={attachManager ? "own" : "shared"} data-pane-background={paneTheme?.background} />
    );
  },
}));
vi.mock("@desktop/renderer/src/features/terminal/terminal-runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createPaneAttachManager: () => ({ dispose: vi.fn() }),
}));
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(), onEvent: vi.fn(() => () => {}) }));

import { invoke } from "@desktop/renderer/src/lib/operator";
import { TabPane } from "@desktop/renderer/src/features/mission-control/TabContent";
import { InStudioPaneContext, StudioPaneControlsHostContext, StudioPaneFindRequestContext, StudioPaneDescribeContext } from "@desktop/renderer/src/features/studio/studio-pane-context";
import { useShellSessions, type ShellSessionSummary } from "@desktop/renderer/src/stores/shell-sessions";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useLocalPaneThemes } from "@desktop/renderer/src/stores/studio/local-pane-themes";
import { useEndTerminalRequest } from "@desktop/renderer/src/features/studio/EndTerminalDialog";
import { useStudioPaneTrees } from "@desktop/renderer/src/stores/studio/studio-pane-trees";
import { useDesktopTerminalControls } from "@desktop/renderer/src/features/terminal/use-desktop-terminal-controls";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { useTabs, type Tab } from "@desktop/renderer/src/stores/tabs";
import { StudioTerminalPane } from "@desktop/renderer/src/features/studio/StudioTerminalPane";
import { useStudioMainTerminal } from "@desktop/renderer/src/features/studio/studio-main-terminal";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { openNewStudioTerminal, openStudioRow, runStudioShortcut, selectStudioRow, useStudioTabsView, useStudioTarget } from "@desktop/renderer/src/features/studio/studio-actions";
import { studioHost, type SidebarRow } from "@matrix-os/ui/studio";
import { singlePaneTab, splitPane } from "@matrix-os/ui/terminal-pane-tree";
import { EMPTY_TERMINAL_EVENTS_STATE, reduceTerminalEvents } from "@matrix-os/ui/terminal-agents";
import { useTerminalAgentEvents } from "@desktop/renderer/src/stores/terminal-agent-events";
import { ComputerBindingContext, createBindingRequest, createComputerBindingStore } from "@matrix-os/ui/computers";
import { AppError } from "../../desktop/src/shared/app-error";

const hex = (n: number) => n.toString(16).padStart(32, "0");
const WS = `tws_${hex(1)}`;
const session = (n: number) => `${WS}:tt_${hex(n)}`;
const ORIGIN = session(1);

const terminals = () => screen.getAllByTestId("terminal");
const sessionsShown = () => terminals().map((node) => node.getAttribute("data-session"));
const focusedSession = () => terminals().find((node) => node.getAttribute("data-focused") === "true")?.getAttribute("data-session");
const paneOf = (name: string) => document.querySelector(`[data-terminal="${name}"]`) as HTMLElement;

async function act$(name: string, action: TerminalPaneAction) {
  const run = paneActions.get(name);
  if (!run) throw new Error(`no pane action for ${name}`);
  await act(async () => { run(action); });
}

function StudioTab({ tab, slot, find = 0 }: { tab: Tab; slot: HTMLElement; find?: number }) {
  return (
    <InStudioPaneContext.Provider value>
      <StudioPaneControlsHostContext.Provider value={slot}>
        <StudioPaneFindRequestContext.Provider value={find}>
          <TabPane tab={tab} active />
        </StudioPaneFindRequestContext.Provider>
      </StudioPaneControlsHostContext.Provider>
    </InStudioPaneContext.Provider>
  );
}

function WithBoundEnd({ request, children }: { request: (path: string, init: RequestInit) => Promise<Response>; children: React.ReactNode }) {
  const target = { ownerId: "owner", machineId: "machine", runtimeSlot: "primary" };
  const signal = new AbortController().signal;
  const store = createComputerBindingStore({ status: "bound", binding: {
    kind: "hosted", computerId: "computer:primary", target, generation: 1, signal,
    request: createBindingRequest({ target, signal, transport: request }),
  } });
  return <ComputerBindingContext.Provider value={store}>{children}</ComputerBindingContext.Provider>;
}

function MountedCloseTab({ tabId }: { tabId: string }) {
  const active = useTabs((state) => state.tabs.find((item) => item.id === tabId));
  if (!active) return null;
  return <InStudioPaneContext.Provider value>
    <StudioTerminalPane tabId={tabId} title={active.title} sharedChrome onClose={() => useTabs.getState().closeTab(tabId)}>
      <TabPane tab={active} active />
    </StudioTerminalPane>
  </InStudioPaneContext.Provider>;
}

let created: number;
let create: ReturnType<typeof vi.fn>;
const api = { post: vi.fn(), get: vi.fn(), patch: vi.fn() };

const initialConnection = useConnection.getState();
beforeEach(() => {
  flags.terminalLooks = false;
  paneActions.clear();
  useStudioPaneTrees.setState({ trees: {}, order: [], besideRequest: null });
  useStudioMainTerminal.setState({ selection: null });
  created = 1;
  create = vi.fn(async () => {
    created += 1;
    return { name: session(created) } as ShellSessionSummary;
  });
  useShellSessions.setState({ sessions: [], create: create as never });
  useConnection.setState({ api: api as never });
  api.post.mockReset();
  api.get.mockReset();
  api.patch.mockReset();
  notify.mockClear();
  notify.error.mockClear();
  vi.mocked(invoke).mockReset();
});

afterEach(() => { cleanup(); useConnection.setState(initialConnection); vi.restoreAllMocks(); });

const tab = (sessionName = ORIGIN, id = "tab-1") => ({ id, kind: "terminal", title: "main", sessionName }) as Tab;

describe("Studio terminal panes", () => {
  it("keeps pointer focus on the sibling when a deferred Project checkout read returns", async () => {
    flags.terminalLooks = true;
    const previousConnection = useConnection.getState();
    const origin = "local:t71";
    const sibling = "local:t72";
    const anchor = { ...tab(origin, "picker-split"), title: "First pane", closable: true };
    const first = singlePaneTab(origin, () => crypto.randomUUID());
    const split = splitPane(first, first.focus, "right", sibling, () => crypto.randomUUID())!;
    useTabs.setState({ tabs: [anchor], activeTabId: anchor.id });
    useStudioPaneTrees.getState().save(anchor.id, { origin, tab: { ...split, focus: first.focus } });
    useConnection.setState({ status: "signed-in", runtimeSlot: "primary", api: null });
    const read = Promise.withResolvers<unknown>();
    const checkout = { projectId: "proj_delayed", checkoutId: "checkout_delayed", computerId: "local" };
    const path = "/home/fixture/projects/delayed";
    const terminal = (id: string, title: string) => ({ id, title, terminalName: title, status: "idle", statusAt: null, turn: 0, seenTurn: null, finished: false });
    vi.mocked(invoke).mockImplementation(async (method, args) => {
      switch (method) {
        case "studio:device-id": return { deviceId: "00000000-0000-4000-8000-000000000001" } as never;
        case "local-terminal:watch": return { status: "ready", terminals: [terminal("t71", "First pane"), terminal("t72", "Second pane")] } as never;
        case "studio:project-checkout-list": return { status: "ok", result: { projects: [] } } as never;
        case "studio:list-folders": return { status: "ok", computerId: "local", path: (args as { path: string }).path, entries: [], truncated: false } as never;
        case "studio:project-checkout-resolve": return { status: "ok", result: { ...checkout, path } } as never;
        case "studio:project-checkout-read": return read.promise as never;
        default: return { value: null } as never;
      }
    });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      const scopes = within(screen.getByRole("region", { name: "Sidebar scopes" }));
      fireEvent.click(await scopes.findByRole("button", { name: "This computer", exact: true }));
      const projects = within(scopes.getByRole("region", { name: "Projects" }));
      const picker = projects.getAllByRole("button", { name: "Open folder…" })[0]!;
      await waitFor(() => expect(picker).toBeEnabled());
      expect(focusedSession()).toBe(origin);
      fireEvent.click(picker);
      await chooseCurrentLocalFolder("projects/delayed");
      await waitFor(() => expect(invoke).toHaveBeenCalledWith("studio:project-checkout-read", { projectId: checkout.projectId }));
      const attachment = within(paneOf(sibling)).getByTestId("terminal");
      fireEvent.pointerDown(attachment);
      expect(focusedSession()).toBe(sibling);
      expect(useTabs.getState().activeTabId).toBe(anchor.id);
      await act(async () => { read.resolve({ status: "ok", result: { projectId: checkout.projectId, name: "Late Project", homeComputerId: null, homeState: "unset",
        checkouts: [{ ...checkout, path, git: { branch: "main", ahead: 0, behind: 0, status: "clean" } }],
        targets: [{ computerId: "local", state: { status: "ready", checkouts: [checkout] } }],
      } }); });
      expect(invoke).not.toHaveBeenCalledWith("studio:project-checkout-opened", checkout);
      expect(useTabs.getState().activeTabId).toBe(anchor.id);
      expect(focusedSession()).toBe(sibling);
      expect(within(paneOf(sibling)).getByTestId("terminal")).toBe(attachment);
    } finally { view.unmount(); useConnection.setState(previousConnection); }
  });

  it("uses the exact canonical pane ID when a mounted terminal has no display facts", () => {
    render(<StudioTab tab={tab()} slot={document.createElement("div")} />);
    expect(screen.getByRole("button", { name: `Find in ${ORIGIN}` })).toBeVisible();
  });

  it.each([false, true])("opens a terminal to the side of the visible main pane (stored terminal = %s)", async (stored) => {
    const first = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1, cwd: "projects/first", incarnation: `ti_${hex(11)}` };
    const second = { ...first, name: session(2), tabId: session(2).split(":")[1]!, cwd: "projects/second", incarnation: `ti_${hex(12)}` };
    const third = { ...first, name: session(3), tabId: session(3).split(":")[1]!, cwd: "projects/third", incarnation: `ti_${hex(13)}` };
    const anchor = { ...tab(third.name), title: "Hidden terminal", closable: true };
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary", api: null });
    vi.mocked(invoke).mockResolvedValue({ value: null } as never);
    useTabs.setState({ tabs: stored ? [anchor] : [], activeTabId: stored ? anchor.id : null });
    useShellSessions.setState({ sessions: [first, second, third] });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(within(browseSessionTree()).getByRole("treeitem", { name: /^first, Idle/ }));
    await waitFor(() => expect(focusedSession()).toBe(first.name));
    const main = paneOf(first.name).closest<HTMLElement>("[data-terminal-pane-layout]")!;
    const original = within(main).getByTestId("terminal");
    fireEvent.contextMenu(within(browseSessionTree()).getByRole("treeitem", { name: /^second, Idle/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open to the side" }));
    await waitFor(() => expect(within(main).getAllByTestId("terminal")).toHaveLength(2));
    expect(within(main).getAllByTestId("terminal")[0]).toBe(original);
    expect(within(main).getAllByTestId("terminal")[1]).toHaveAttribute("data-session", second.name);
    expect(useTabs.getState().tabs).toHaveLength(stored ? 2 : 1);
    expect(create).not.toHaveBeenCalled();
  });

  it("renames a hosted row, its mounted pane and explicit tab when the exact live cwd changes", async () => {
    const ref = { workspaceId: WS, tabId: ORIGIN.split(":")[1]! };
    const incarnation = `ti_${hex(11)}`;
    const listed = { ...ref, name: ORIGIN, cwd: "projects/start", incarnation, revision: 1, workspaceRevision: 1, subtitle: "Terminal",
      currentFolder: { cwd: "projects/current-listed", incarnation, updatedAt: new Date().toISOString() } };
    const previousConnection = useConnection.getState();
    const previousEvents = useTerminalAgentEvents.getState();
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary", api: null });
    useTabs.setState({ tabs: [], activeTabId: null });
    useShellSessions.setState({ sessions: [listed] });
    vi.mocked(invoke).mockResolvedValue({ value: null } as never);
    const snapshot = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, {
      type: "snapshot", seq: 1, tabs: [{ ref, name: "legacy title", cwd: listed.cwd, state: "live" }],
    });
    useTerminalAgentEvents.setState({ ...snapshot, runtimeSlot: "primary" });
    const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const row = (title: string) => within(browseSessionTree()).getByRole("treeitem", { name: new RegExp(`^${title}, Idle`) });
    const cwd = (seq: number, path: string, version: string) => {
      act(() => useTerminalAgentEvents.setState(reduceTerminalEvents(useTerminalAgentEvents.getState(), {
        type: "event", seq, event: { kind: "cwd", ref, currentFolder: { cwd: path, incarnation: version, updatedAt: new Date().toISOString() } },
      })));
    };
    try {
      fireEvent.click(row("current-listed"));
      const attach = screen.getByTestId("terminal");
      cwd(2, "projects/scratchpad", incarnation);
      expect(row("scratchpad")).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("button", { name: "Find in scratchpad" })).toBeVisible();
      expect(screen.getByTestId("terminal")).toBe(attach);
      fireEvent.click(within(row("scratchpad")).getByRole("button", { name: "Open scratchpad in a tab" }));
      expect(screen.getByRole("tab", { name: /scratchpad/ })).toHaveAttribute("aria-selected", "true");
      cwd(3, "projects/foreign", `ti_${hex(12)}`);
      expect(row("current-listed")).toBeVisible();
      expect(screen.getByRole("button", { name: "Find in current-listed" })).toBeVisible();
      expect(screen.getByRole("tab", { name: /current-listed/ })).toHaveAttribute("aria-selected", "true");
      expect(paneOf(ORIGIN)).toHaveTextContent("projects/current-listed");
      expect(screen.queryByText("foreign")).toBeNull();
    } finally { view.unmount(); useConnection.setState(previousConnection); useTerminalAgentEvents.setState(previousEvents); }
  });

  it("ends the exact hosted row from its right-click menu without opening the target tab", async () => {
    const first = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1, cwd: "projects/first", incarnation: `ti_${hex(11)}` };
    const second = { ...first, name: session(2), tabId: session(2).split(":")[1]!, cwd: "projects/second", incarnation: `ti_${hex(12)}` };
    const request = vi.fn(async () => new Response(null, { status: 204 }));
    const target = { ownerId: "owner", machineId: "machine", runtimeSlot: "primary" };
    const signal = new AbortController().signal;
    const store = createComputerBindingStore({ status: "bound", binding: {
      kind: "hosted", computerId: "computer:primary", target, generation: 1, signal,
      request: createBindingRequest({ target, signal, transport: request }),
    } });
    const previous = useConnection.getState();
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary", api: null });
    vi.mocked(invoke).mockResolvedValue({ value: null } as never);
    useTabs.setState({ tabs: [], activeTabId: null });
    useShellSessions.setState({ sessions: [first, second] });
    const view = render(<ComputerBindingContext.Provider value={store}><DesktopStudioRoot onViewChange={vi.fn()} /></ComputerBindingContext.Provider>);
    try {
      fireEvent.click(within(browseSessionTree()).getByRole("treeitem", { name: /^first, Idle/ }));
      const original = await screen.findByTestId("terminal");
      fireEvent.contextMenu(within(browseSessionTree()).getByRole("treeitem", { name: /^second, Idle/ }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Close terminal" }));
      await waitFor(() => expect(screen.queryByRole("treeitem", { name: /^second, Idle/ })).toBeNull());
      expect(request).toHaveBeenCalledWith(`/api/terminal/workspaces/${WS}/tabs/${second.tabId}/end?expectedIncarnation=${second.incarnation}`, expect.objectContaining({ method: "DELETE" }));
      expect(screen.getByTestId("terminal")).toBe(original);
      expect(useTabs.getState().tabs.map(t => t.sessionName)).toEqual([first.name]);
      expect(screen.queryByRole("alertdialog")).toBeNull();
    } finally { view.unmount(); useConnection.setState(previous); }
  });

  it.each(["typed", "legacy"] as const)("confirms the exact aggregate foreground from a %s stream before End", async (source) => {
    const ref = { workspaceId: WS, tabId: ORIGIN.split(":")[1]! };
    const incarnation = `ti_${hex(11)}`;
    const shell = { ...ref, name: ORIGIN, cwd: "projects/current", incarnation, revision: 1, workspaceRevision: 1, subtitle: "Work shell" };
    const restored: Tab = { id: "busy-aggregate", kind: "terminals", title: "Terminals", closable: true };
    const completion = vi.fn(async () => new Response(null, { status: 204 }));
    const previousConnection = useConnection.getState();
    const previousEvents = useTerminalAgentEvents.getState();
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary", api: null });
    useTabs.setState({ tabs: [restored], activeTabId: restored.id });
    useShellSessions.setState({ sessions: [shell] });
    vi.mocked(invoke).mockResolvedValue({ value: null } as never);
    const snapshot = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, {
      type: "snapshot", seq: 1, tabs: [{ ref, name: "work", cwd: shell.cwd, state: "live",
        ...(source === "typed" ? { sidebar: { incarnation, workspaceTab: { ...ref, tabName: "Work shell" }, foreground: { name: "vim" } } } : { agentStatus: "blocked" }) }],
    });
    if (source === "typed") expect(snapshot.tabs[ORIGIN]?.sidebar?.foreground).toEqual({ name: "vim" });
    useTerminalAgentEvents.setState({ ...snapshot, runtimeSlot: "primary" });
    const view = render(<WithBoundEnd request={completion}><DesktopStudioRoot onViewChange={vi.fn()} /></WithBoundEnd>);
    try {
      await screen.findByTestId("terminal");
      if (source === "typed") fireEvent.click(screen.getByRole("button", { name: /^Close pane Work shell/ }));
      else act(() => { runStudioShortcut("terminal.end"); });
      const confirm = screen.getByRole("alertdialog", { name: "End Work shell?" });
      expect(confirm).toHaveTextContent(source === "typed" ? "vim is still running." : "A program is still running.");
      expect(completion).not.toHaveBeenCalled();
      fireEvent.click(within(confirm).getByRole("button", { name: "Keep" }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.getByTestId("terminal")).toBeVisible();
    } finally { view.unmount(); useConnection.setState(previousConnection); useTerminalAgentEvents.setState(previousEvents); }
  });

  it("reconciles an ended background split anchor without replacing its live sibling attachment", async () => {
    const first = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1, cwd: "projects/first", incarnation: `ti_${hex(11)}` };
    const second = { ...first, name: session(2), tabId: session(2).split(":")[1]!, cwd: "projects/second", incarnation: `ti_${hex(12)}` };
    const restored: Tab = { id: "background-split", kind: "terminal", sessionName: first.name, title: "Terminal", closable: true };
    const foreground: Tab = { id: "foreground", kind: "notes", title: "Notes", closable: true };
    const completion = vi.fn(async () => new Response(null, { status: 204 }));
    const previousConnection = useConnection.getState();
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary", api: null });
    vi.mocked(invoke).mockResolvedValue({ value: null } as never);
    useTabs.setState({ tabs: [restored, foreground], activeTabId: restored.id });
    useShellSessions.setState({ sessions: [first, second] });
    const solo = singlePaneTab(first.name, () => crypto.randomUUID());
    const split = splitPane(solo, solo.focus, "right", second.name, () => crypto.randomUUID())!;
    useStudioPaneTrees.getState().save(restored.id, { origin: first.name, tab: split });
    const view = render(<WithBoundEnd request={completion}><DesktopStudioRoot onViewChange={vi.fn()} /></WithBoundEnd>);
    try {
      const sibling = within(paneOf(second.name)).getByTestId("terminal");
      expect(sibling).toHaveAttribute("data-focused", "true");
      fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
      expect(useTabs.getState().activeTabId).toBe(foreground.id);
      const row = within(browseSessionTree()).getAllByRole("treeitem", { name: /^first, Idle/ }).find((item) => !item.hasAttribute("aria-expanded"));
      expect(row).toBeDefined();
      fireEvent.contextMenu(row!);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Close terminal" }));
      await waitFor(() => expect(useShellSessions.getState().sessions.map(({ name }) => name)).toEqual([second.name]));
      expect(useTabs.getState().activeTabId).toBe(foreground.id);
      expect(useTabs.getState().tabs.find(({ id }) => id === restored.id)?.sessionName).toBe(second.name);
      fireEvent.click(sessionTabs().getByRole("tab", { name: /second/ }));
      expect(paneOf(first.name)).toBeNull();
      expect(within(paneOf(second.name)).getByTestId("terminal")).toBe(sibling);
      expect(sibling).toHaveAttribute("data-focused", "true");
    } finally { view.unmount(); useConnection.setState(previousConnection); }
  });

  it("closing the background anchor leaves the primary terminal mounted", async () => {
    const first = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1, cwd: "projects/first", incarnation: `ti_${hex(11)}` };
    const anchor: Tab = { id: "background-notes", title: "Background", kind: "notes", closable: true };
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary", api: null });
    vi.mocked(invoke).mockResolvedValue({ value: null } as never);
    useTabs.setState({ tabs: [anchor], activeTabId: anchor.id });
    useShellSessions.setState({ sessions: [first] });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(within(browseSessionTree()).getByRole("treeitem", { name: /^first, Idle/ }));
    const original = await screen.findByTestId("terminal");
    fireEvent.click(screen.getByRole("button", { name: "Close Background" }));
    expect(useTabs.getState().tabs.map(t => t.sessionName)).toEqual([first.name]);
    expect(screen.getByTestId("terminal")).toBe(original);
  });

  it.each(["explicit", "remount"] as const)("ignores a verified remote callback after a newer view intent (%s)", async (intent) => {
    const origin = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1, cwd: "projects/first", incarnation: `ti_${hex(11)}` };
    const [workspaceId, tabId] = session(2).split(":") as [string, string];
    const remote: SidebarRow = { type: "session", key: "remote", depth: 1, computerId: "computer:owned-7", projectId: "",
      session: { id: session(2), title: "Remote agent", kind: "agent", status: "idle" },
      node: { nodeId: "agent-2", role: "agent", name: "Remote agent", runtimeSlot: "owned-7" } };
    const previousConnection = useConnection.getState();
    let finishSwitch!: () => void;
    const switchedApi = { ...api, forSession: () => api, forRuntime: () => api, baseUrl: "https://gateway.test" };
    const selectRuntime = vi.fn(() => new Promise<void>((resolve) => {
      finishSwitch = () => { useConnection.setState({ runtimeSlot: "owned-7", api: switchedApi as never }); resolve(); };
    }));
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary", api: null, selectRuntime });
    vi.mocked(invoke).mockResolvedValue({ value: null } as never);
    useTabs.setState({ tabs: [], activeTabId: null });
    useShellSessions.setState({ sessions: [origin] });
    let view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    try {
      act(() => {
        if (intent === "explicit") openStudioRow(remote, "computer:primary");
        else selectStudioRow(remote, "computer:primary");
      });
      expect(selectRuntime).toHaveBeenCalledWith("owned-7", expect.any(AbortSignal));
      if (intent === "explicit") fireEvent.click(within(browseSessionTree()).getByRole("treeitem", { name: /^first, Idle/ }));
      else { view.unmount(); view = render(<DesktopStudioRoot onViewChange={vi.fn()} />); }
      await act(async () => { finishSwitch(); });
      expect(useTabs.getState().tabs.map(t => t.sessionName)).toEqual(intent === "explicit" ? [ORIGIN] : []);
      expect(useStudioMainTerminal.getState().selection?.tab.sessionName).not.toBe(`${workspaceId}:${tabId}`);
    } finally { view.unmount(); useConnection.setState(previousConnection); }
  });

  it.each(["select current", "close before primary", "close before explicit"] as const)(
    "cancels the actual runtime transition when navigation changes (%s)", async (intent) => {
      const current = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1, cwd: "projects/current" };
      const remote: SidebarRow = { type: "session", key: "remote", depth: 1, computerId: "computer:owned-7", projectId: "",
        session: { id: session(2), title: "Remote agent", kind: "agent", status: "idle" },
        node: { nodeId: "agent-2", role: "agent", name: "Remote agent", runtimeSlot: "owned-7" } };
      const previousConnection = useConnection.getState();
      const foreground: Tab = { id: "last-foreground", title: "Foreground", kind: "notes", closable: true };
      let actualRuntime = "primary";
      let activeId: string | undefined;
      let finishSwitch!: () => void;
      let refuseSwitch!: (error: Error) => void;
      vi.mocked(invoke).mockImplementation(async (channel, payload) => {
        if (channel === "runtime:select") {
          activeId = (payload as { selectionId?: string }).selectionId;
          return await new Promise((resolve, reject) => {
            finishSwitch = () => { actualRuntime = "owned-7"; resolve({ ok: true }); };
            refuseSwitch = reject;
          });
        }
        if (String(channel) === "runtime:cancel-selection" && (payload as { selectionId?: string }).selectionId === activeId) {
          refuseSwitch(new Error("Terminal selection canceled"));
          return { ok: true } as never;
        }
        if (channel === "auth:status") return { signedIn: true, handle: "fixture", userId: "owner", runtimeSlot: actualRuntime,
          authGeneration: 1, platformHost: "https://gateway.test" } as never;
        return { value: null } as never;
      });
      useConnection.setState({ status: "signed-in", userId: "owner", handle: "fixture", runtimeSlot: "primary", api: null,
        platformHost: "https://gateway.test", authGeneration: 1, selectRuntime: useConnection.getInitialState().selectRuntime });
      useTabs.setState({ tabs: [foreground], activeTabId: foreground.id });
      useShellSessions.setState({ sessions: [current] });
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ workspaces: [], projects: [] }), { status: 200 }));
      const view = render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      try {
        act(() => {
          if (intent === "close before primary") selectStudioRow(remote, "computer:primary");
          else openStudioRow(remote, "computer:primary");
        });
        await waitFor(() => expect(finishSwitch).toBeDefined());
        if (intent === "select current") fireEvent.click(within(browseSessionTree()).getByRole("treeitem", { name: /^current, Idle/ }));
        else fireEvent.click(screen.getByRole("button", { name: "Close Foreground" }));
        const canceled = vi.mocked(invoke).mock.calls.some(([channel]) => String(channel) === "runtime:cancel-selection");
        if (!canceled) await act(async () => { finishSwitch(); });
        await waitFor(() => expect(useConnection.getState().runtimeSlot).toBe("primary"));
        expect(canceled).toBe(true);
        if (intent === "select current") {
          expect(paneOf(current.name)).toBeVisible();
          expect(useTabs.getState().tabs).toEqual([foreground, expect.objectContaining({ sessionName: current.name })]);
        } else {
          expect(useTabs.getState().tabs).toEqual([]);
          expect(useStudioMainTerminal.getState().selection).toBeNull();
        }
      } finally { view.unmount(); useConnection.setState(previousConnection); fetch.mockRestore(); }
    },
  );

  it("switches existing sessions from the sidebar without duplicating tabs or creating place tabs", async () => {
    // Other Library tabs keep their attachments mounted offscreen.
    const activeSessions = () => {
      const layout = paneOf(focusedSession()!).closest<HTMLElement>("[data-terminal-pane-layout]")!;
      return within(layout).getAllByTestId("terminal").map(node => node.getAttribute("data-session"));
    };
    const first = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1, cwd: "projects/first", incarnation: `ti_${hex(11)}` };
    const second = { ...first, name: session(2), tabId: session(2).split(":")[1]!, cwd: "projects/second", incarnation: `ti_${hex(12)}` };
    const third = { ...first, name: session(3), tabId: session(3).split(":")[1]!, cwd: "projects/third", incarnation: `ti_${hex(13)}` };
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary", api: null });
    vi.mocked(invoke).mockResolvedValue({ value: null } as never);
    useTabs.setState({ tabs: [], activeTabId: null });
    useStudioMainTerminal.setState({ selection: null });
    useShellSessions.setState({ sessions: [first, second, third] });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    fireEvent.click(within(browseSessionTree()).getByRole("treeitem", { name: /^first, Idle/ }));
    await waitFor(() => expect(focusedSession()).toBe(first.name));
    expect(useTabs.getState().tabs.map(t => t.sessionName)).toEqual([first.name]);
    fireEvent.click(within(browseSessionTree()).getByRole("treeitem", { name: /^second, Idle/ }));
    await waitFor(() => expect(focusedSession()).toBe(second.name));
    expect(activeSessions()).toEqual([second.name]);
    expect(useTabs.getState().tabs.map(t => t.sessionName)).toEqual([first.name, second.name]);
    expect(within(browseSessionTree()).getByRole("treeitem", { name: /^second, Idle/ })).toHaveAttribute("aria-selected", "true");
    const selected = useTabs.getState().tabs.find(t => t.id === useTabs.getState().activeTabId)!;
    const solo = singlePaneTab(second.name, () => crypto.randomUUID());
    const split = splitPane(solo, solo.focus, "right", first.name, () => crypto.randomUUID())!;
    act(() => useStudioPaneTrees.getState().save(selected.id, { origin: second.name, tab: split }));
    fireEvent.click(within(browseSessionTree()).getByRole("treeitem", { name: /^third,/ }));
    await waitFor(() => expect(activeSessions()).toEqual([third.name]));
    fireEvent.click(within(browseSessionTree()).getAllByRole("treeitem", { name: /^second,/ })[0]!);
    await waitFor(() => expect(activeSessions()).toEqual([second.name, first.name]));
    expect(useTabs.getState().tabs.map(t => t.sessionName)).toEqual([first.name, second.name, third.name]);
    fireEvent.click(within(within(browseSessionTree()).getAllByRole("treeitem", { name: /^second,/ })[0]!)
      .getByRole("button", { name: "Open second in a tab" }));
    expect(useTabs.getState().tabs.map(t => t.sessionName)).toEqual([first.name, second.name, third.name]);
    await waitFor(() => expect(activeSessions()).toEqual([second.name, first.name]));
    const explicit = sessionTabs().getByRole("tab", { selected: true });
    expect(explicit).toHaveTextContent("second");
    expect(explicit.querySelectorAll("[data-herdr-agent]")).toHaveLength(1);
    expect(explicit.querySelector(".st-computer-mark")).toBeNull();
    expect(paneOf(second.name)).toHaveTextContent("This computer · projects/second");
    fireEvent.click(within(browseSessionTree()).getByRole("treeitem", { name: /^third,/ }), { metaKey: true });
    expect(useTabs.getState().tabs.map((tab) => tab.sessionName)).toEqual([first.name, second.name, third.name]);
    fireEvent.click(within(browseSessionTree()).getAllByRole("treeitem", { name: /^second,/ })[0]!);
    const tabs = sessionTabs();
    const reachable = tabs.getByRole("tab", { name: "second" });
    expect(reachable).toHaveAttribute("tabindex", "0");
    expect(reachable).toHaveAttribute("aria-selected", "true");
    reachable.focus();
    expect(tabs.getByRole("tab", { selected: true })).toBe(reachable);
    fireEvent.keyDown(reachable, { key: "ArrowDown" });
    expect(tabs.getByRole("tab", { name: "third", selected: true })).toHaveFocus();
  });

  it("uses the Herdr tree for a restored aggregate Terminal tab only when Studio hosts it", async () => {
    const restored: Tab = { id: "restored-terminals", kind: "terminals", title: "Terminal", closable: true };
    const listed = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1, cwd: "projects/current", subtitle: "Restored shell" };
    useConnection.setState({ api: null });
    useShellSessions.setState({ sessions: [listed] });
    const studio = render(<InStudioPaneContext.Provider value><TabPane tab={restored} active /></InStudioPaneContext.Provider>);
    await screen.findByTestId("terminal");
    expect(studio.container.querySelector("[data-terminal-pane-layout]")).toBeInTheDocument();
    expect(sessionsShown()).toEqual([ORIGIN]);
    studio.unmount();
    const classic = render(<TabPane tab={restored} active />);
    await screen.findByTestId("terminal");
    expect(classic.container.querySelector("[data-terminal-pane-layout]")).toBeNull();
    expect(classic.container.querySelector("[data-terminal-detail]")).toBeInTheDocument();
  });

  it("retries a failed first terminal creation from the empty Studio aggregate", async () => {
    const listed = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1, cwd: "projects/current", subtitle: "New shell" };
    useTabs.setState({ tabs: [], activeTabId: null });
    useStudioTarget.getState().setSelection("all");
    create.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      useShellSessions.setState({ sessions: [listed] });
      return listed;
    });
    await openNewStudioTerminal();
    const aggregate = useTabs.getState().tabs[0]!;
    expect(aggregate.kind).toBe("terminals");
    render(<InStudioPaneContext.Provider value><TabPane tab={aggregate} active /></InStudioPaneContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    await waitFor(() => expect(sessionsShown()).toEqual([ORIGIN]));
    expect(create).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("terminal").closest("[data-terminal-pane-layout]")).toBeInTheDocument();
  });

  it("confirms the focused busy restored aggregate pane and leaves its sibling attached", async () => {
    const restored: Tab = { id: "restored-split", kind: "terminals", title: "Terminal", closable: true };
    const origin: ShellSessionSummary = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1,
      cwd: "projects/current", incarnation: `ti_${hex(11)}`, subtitle: "Busy shell", agent: "codex", visualStatus: "running" };
    const sibling = { ...origin, name: session(2), tabId: session(2).split(":")[1]!, subtitle: "Sibling shell", agent: undefined, visualStatus: "idle" as const };
    const deletion = vi.fn(async () => new Response(null, { status: 204 }));
    useTabs.setState({ tabs: [restored], activeTabId: restored.id });
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary" });
    useShellSessions.setState({ sessions: [origin, sibling] });
    const solo = singlePaneTab(ORIGIN, () => crypto.randomUUID());
    const split = splitPane(solo, solo.focus, "right", sibling.name, () => crypto.randomUUID())!;
    useStudioPaneTrees.getState().save(restored.id, { origin: ORIGIN, tab: { ...split, focus: solo.focus } });
    useStudioTabsView.getState().setMounted(true);
    try {
      render(<WithBoundEnd request={deletion}><InStudioPaneContext.Provider value><TabPane tab={restored} active /></InStudioPaneContext.Provider></WithBoundEnd>);
      const liveSibling = within(paneOf(sibling.name)).getByTestId("terminal");
      act(() => { runStudioShortcut("terminal.end"); });
      const confirm = within(paneOf(ORIGIN)).getByRole("alertdialog");
      expect(confirm).toHaveTextContent("codex is still running.");
      expect(deletion).not.toHaveBeenCalled();
      fireEvent.click(within(confirm).getByRole("button", { name: "End" }));
      await waitFor(() => expect(sessionsShown()).toEqual([sibling.name]));
      expect(screen.getByTestId("terminal")).toBe(liveSibling);
      expect(deletion).toHaveBeenCalledWith(`/api/terminal/workspaces/${WS}/tabs/${origin.tabId}/end?expectedIncarnation=${origin.incarnation}`, expect.objectContaining({ method: "DELETE" }));
      expect(useTabs.getState().activeTabId).toBe(restored.id);
    } finally { useStudioTabsView.getState().setMounted(false); }
  });

  // Hamed 2026-12-13: ⌘W behaves like the tab's ×: the last pane's tab closes and its terminal keeps running.
  it("⌘W on the last pane closes the tab like × and ends nothing", () => {
    flags.terminalLooks = true;
    useTabs.setState({ tabs: [{ ...tab(), id: "w-like-x", closable: true }], activeTabId: "w-like-x" });
    useStudioTabsView.getState().setMounted(true);
    try {
      render(<StudioTab tab={useTabs.getState().tabs[0]!} slot={document.createElement("span")} />);
      act(() => { runStudioShortcut("tabs.close"); });
      expect(useTabs.getState().tabs.some((entry) => entry.id === "w-like-x")).toBe(false);
      expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("local-terminal:kill", expect.anything());
      expect(useEndTerminalRequest.getState().pending).toBeNull();
    } finally { useStudioTabsView.getState().setMounted(false); }
  });

  it("⌘⇧W confirms the final busy pane before ending its exact birth (Hamed 2026-12-13: ⌘W only closes the view)", async () => {
    flags.terminalLooks = true;
    const active: Tab = { ...tab(), id: "v1-final-busy", closable: true };
    const origin: ShellSessionSummary = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1,
      cwd: "projects/current", incarnation: `ti_${hex(11)}`, subtitle: "Busy shell", agent: "codex", visualStatus: "running" };
    const deletion = vi.fn(async () => new Response(null, { status: 204 }));
    useTabs.setState({ tabs: [active], activeTabId: active.id });
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary" });
    useShellSessions.setState({ sessions: [origin] });
    const previousEvents = useTerminalAgentEvents.getState();
    const observed = { connected: true, runtimeSlot: "primary", tabs: {
      [ORIGIN]: { ref: { workspaceId: origin.workspaceId!, tabId: origin.tabId! }, name: "Busy shell", cwd: origin.cwd!, state: "live", sidebar: {
        incarnation: origin.incarnation!, workspaceTab: { workspaceId: origin.workspaceId!, tabId: origin.tabId! }, foreground: { name: "codex" },
      } },
    } } as const;
    useTerminalAgentEvents.setState(observed);
    useStudioTabsView.getState().setMounted(true);
    try {
      render(<WithBoundEnd request={deletion}><MountedCloseTab tabId={active.id} /></WithBoundEnd>);
      const attachment = within(paneOf(ORIGIN)).getByTestId("terminal");
      act(() => { runStudioShortcut("terminal.end"); });
      const confirm = screen.getByRole("alertdialog");
      expect(confirm).toHaveTextContent("codex is still running.");
      fireEvent.click(within(confirm).getByRole("button", { name: "Keep" }));
      expect(screen.getByTestId("terminal")).toBe(attachment);
      expect(deletion).not.toHaveBeenCalled();
      act(() => { runStudioShortcut("terminal.end"); });
      act(() => { useTerminalAgentEvents.setState({ runtimeSlot: "other-computer" }); });
      fireEvent.click(screen.getByRole("button", { name: "End" }));
      await waitFor(() => expect(screen.getByRole("alertdialog")).toHaveTextContent("It could not be ended."));
      expect(deletion).not.toHaveBeenCalled();
      expect(screen.getByTestId("terminal")).toBe(attachment);
      act(() => { useTerminalAgentEvents.setState(observed); });
      fireEvent.click(screen.getByRole("button", { name: "End" }));
      await waitFor(() => expect(useTabs.getState().tabs.some((item) => item.id === active.id)).toBe(false));
      expect(deletion).toHaveBeenCalledExactlyOnceWith(`/api/terminal/workspaces/${WS}/tabs/${origin.tabId}/end?expectedIncarnation=${origin.incarnation}`,
        expect.objectContaining({ method: "DELETE", headers: expect.objectContaining({ "x-matrix-expected-target": expect.any(String) }) }));
    } finally {
      useStudioTabsView.getState().setMounted(false);
      useTerminalAgentEvents.setState(previousEvents);
    }
  });

  it.each([
    ["t91", "zsh", undefined], ["t91", "codex", 1712345678901],
    ["ci/t91", "zsh", 1712345678902], ["ci/t91", "codex", undefined], ["ci/t91", "vim", 1712345678903],
  ] as const)("⌘⇧W ends the last native pane at %s, confirming only non-shell foreground (%s)", async (address, program, createdAtMs) => {
    flags.terminalLooks = true;
    const active: Tab = { ...tab(`local:${address}`), id: "v1-native-final", closable: true };
    const foreground = program === "codex" ? { name: program, agent: program } : { name: program };
    const fact = { id: address, title: "Native release pane", terminalName: "Native release pane", createdAtMs, foreground, status: null, statusAt: null, turn: 0, seenTurn: null, finished: false };
    let settle!: (result: { ok: boolean }) => void;
    const end = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { settle = resolve; }));
    const deletion = vi.fn(async () => new Response(null, { status: 204 }));
    const previousConnection = useConnection.getState();
    const fixtureApi = {
      baseUrl: "https://fixture.invalid",
      forRuntime: () => fixtureApi,
      forSession: () => fixtureApi,
      get: vi.fn(async () => ({ workspaces: [], projects: [] })),
      post: vi.fn(async () => ({})),
    };
    vi.mocked(invoke).mockImplementation(async (channel) => {
      if (channel === "local-terminal:watch") return { status: "ready", terminals: [fact] } as never;
      if (channel === "local-terminal:kill") return end() as never;
      if (channel === "local-terminal:machines") return { status: "ready", machines: [{ name: "ci", target: "owner@ci", state: "connected" }] } as never;
      return { value: null } as never;
    });
    useTabs.setState({ tabs: [active], activeTabId: active.id });
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary", platformHost: fixtureApi.baseUrl, api: fixtureApi as never });
    const view = render(<WithBoundEnd request={deletion}><DesktopStudioRoot onViewChange={vi.fn()} /></WithBoundEnd>);
    try {
      await waitFor(() => expect(paneOf(active.sessionName!)).toHaveTextContent(fact.title));
      const attachment = within(paneOf(active.sessionName!)).getByTestId("terminal");
      act(() => { runStudioShortcut("terminal.end"); });
      if (program !== "zsh") {
        const confirm = screen.getByRole("alertdialog");
        expect(confirm).toHaveTextContent(`${program} is still running.`);
        expect(vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "local-terminal:kill")).toEqual([]);
        fireEvent.click(within(confirm).getByRole("button", { name: "Keep" }));
        expect(screen.getByTestId("terminal")).toBe(attachment);
        expect(end).not.toHaveBeenCalled();
        act(() => { runStudioShortcut("terminal.end"); });
        fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "End" }));
      } else {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      }
      const args = { id: address, expected: { ...(createdAtMs ? { createdAtMs } : {}), foreground } };
      expect(invoke).toHaveBeenCalledWith("local-terminal:kill", args);
      expect(screen.getByTestId("terminal")).toBe(attachment);
      await act(async () => { settle({ ok: false }); });
      expect(screen.getByTestId("terminal")).toBe(attachment);
      if (program === "zsh") act(() => { runStudioShortcut("terminal.end"); });
      else fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "End" }));
      expect(end).toHaveBeenCalledTimes(2);
      expect(vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "local-terminal:kill")).toEqual([
        ["local-terminal:kill", args], ["local-terminal:kill", args],
      ]);
      await act(async () => { settle({ ok: true }); });
      await waitFor(() => expect(screen.queryByTestId("terminal")).toBeNull());
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(deletion).not.toHaveBeenCalled();
      expect(useConnection.getState().runtimeSlot).toBe("primary");
    } finally { view.unmount(); useConnection.setState(previousConnection); }
  });

  it.each([[ORIGIN, session(2)], ["local:t1", "local:t2"], ["local:ci/t1", "local:ci/t2"]])("V1 focused Close keeps a split sibling mounted without ending either terminal (%s)", (origin, secondary) => {
    flags.terminalLooks = true;
    const active: Tab = { ...tab(origin), id: "v1-focused-split", closable: true };
    const deletion = vi.fn(async () => new Response(null, { status: 204 }));
    const solo = singlePaneTab(origin, () => crypto.randomUUID());
    const split = splitPane(solo, solo.focus, "right", secondary, () => crypto.randomUUID())!;
    useTabs.setState({ tabs: [active], activeTabId: active.id });
    useStudioPaneTrees.getState().save(active.id, { origin, tab: { ...split, focus: solo.focus } });
    useStudioTabsView.getState().setMounted(true);
    try {
      render(<WithBoundEnd request={deletion}><MountedCloseTab tabId={active.id} /></WithBoundEnd>);
      const sibling = within(paneOf(secondary)).getByTestId("terminal");
      act(() => { runStudioShortcut("tabs.close"); });
      expect(sessionsShown()).toEqual([secondary]);
      expect(screen.getByTestId("terminal")).toBe(sibling);
      expect(focusedSession()).toBe(secondary);
      expect(useTabs.getState().activeTabId).toBe(active.id);
      expect(deletion).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalledWith("local-terminal:kill", expect.anything());
    } finally { useStudioTabsView.getState().setMounted(false); }
  });

  it("⌘⇧W claims one idle End until it settles and permits retry", async () => {
    flags.terminalLooks = true;
    const active: Tab = { ...tab(), id: "v1-final-idle", closable: true };
    const ref = { workspaceId: WS, tabId: ORIGIN.split(":")[1]! };
    const incarnation = `ti_${hex(11)}`;
    const origin: ShellSessionSummary = { ...ref, name: ORIGIN, revision: 1, workspaceRevision: 1, cwd: "projects/current", incarnation };
    let settleEnd!: (value: Response) => void;
    let response = new Promise<Response>((resolve) => { settleEnd = resolve; });
    const deletion = vi.fn(() => response);
    const previousEvents = useTerminalAgentEvents.getState();
    useTabs.setState({ tabs: [active], activeTabId: active.id });
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary" });
    useShellSessions.setState({ sessions: [origin] });
    useTerminalAgentEvents.setState({ connected: true, runtimeSlot: "primary", tabs: {
      [ORIGIN]: { ref, name: ORIGIN, cwd: origin.cwd, state: "live", sidebar: { incarnation, workspaceTab: ref, foreground: { name: "zsh" } } },
    } });
    useStudioTabsView.getState().setMounted(true);
    try {
      render(<WithBoundEnd request={deletion}><MountedCloseTab tabId={active.id} /></WithBoundEnd>);
      const attachment = screen.getByTestId("terminal");
      act(() => { runStudioShortcut("terminal.end"); });
      act(() => { runStudioShortcut("terminal.end"); });
      expect(deletion).toHaveBeenCalledOnce();
      expect(screen.getByTestId("terminal")).toBe(attachment);
      await act(async () => { settleEnd(new Response(null, { status: 409 })); });
      expect(screen.getByTestId("terminal")).toBe(attachment);
      response = Promise.resolve(new Response(null, { status: 204 }));
      act(() => { runStudioShortcut("terminal.end"); });
      await waitFor(() => expect(screen.queryByTestId("terminal")).toBeNull());
      expect(deletion).toHaveBeenCalledTimes(2);
    } finally {
      useStudioTabsView.getState().setMounted(false);
      useTerminalAgentEvents.setState(previousEvents);
    }
  });

  it.each(["terminals", "terminal"] as const)("a late End does not close the %s tab after its target pane was hidden", async (kind) => {
    const restored: Tab = { id: "split-late-end", kind, title: "Terminal", closable: true, ...(kind === "terminal" ? { sessionName: ORIGIN } : {}) };
    const sibling: ShellSessionSummary = { name: ORIGIN, workspaceId: WS, tabId: ORIGIN.split(":")[1]!, revision: 1, workspaceRevision: 1,
      cwd: "projects/current", incarnation: `ti_${hex(12)}`, subtitle: "Original shell", visualStatus: "idle" };
    const busy = { ...sibling, name: session(2), tabId: session(2).split(":")[1]!, subtitle: "Busy shell", agent: "codex" as const, visualStatus: "running" as const };
    let finishEnd!: (value: Response) => void;
    const deletion = vi.fn(() => new Promise<Response>((resolve) => { finishEnd = resolve; }));
    useTabs.setState({ tabs: [restored], activeTabId: restored.id });
    useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "primary" });
    useShellSessions.setState({ sessions: [sibling, busy] });
    const solo = singlePaneTab(ORIGIN, () => crypto.randomUUID());
    const split = splitPane(solo, solo.focus, "right", busy.name, () => crypto.randomUUID())!;
    useStudioPaneTrees.getState().save(restored.id, { origin: ORIGIN, tab: split });
    useStudioTabsView.getState().setMounted(true);
    try {
      const pane = <InStudioPaneContext.Provider value><TabPane tab={restored} active /></InStudioPaneContext.Provider>;
      const computer = { name: "Main computer", kind: "matrix" as const, connection: "connected" as const };
      render(<WithBoundEnd request={deletion}>{kind === "terminals" ? pane : <StudioTerminalPane sharedChrome tabId={restored.id} title={restored.title} computer={computer}
        describe={(name) => ({ title: name })} onClose={() => useTabs.getState().closeTab(restored.id)}>{pane}</StudioTerminalPane>}</WithBoundEnd>);
      const originalNode = within(paneOf(sibling.name)).getByTestId("terminal");
      act(() => { runStudioShortcut("terminal.end"); });
      fireEvent.click(within(paneOf(busy.name)).getByRole("button", { name: "End" }));
      expect(deletion).toHaveBeenCalledWith(`/api/terminal/workspaces/${WS}/tabs/${busy.tabId}/end?expectedIncarnation=${busy.incarnation}`, expect.objectContaining({ method: "DELETE" }));
      await act$(busy.name, { type: "close" });
      expect(sessionsShown()).toEqual([sibling.name]);
      await act(async () => { finishEnd(new Response(null, { status: 204 })); });
      expect(useTabs.getState().activeTabId).toBe(restored.id);
      expect(useTabs.getState().tabs.some((tab) => tab.id === restored.id)).toBe(true);
      expect(screen.getByTestId("terminal")).toBe(originalNode);
    } finally { useStudioTabsView.getState().setMounted(false); }
  });
  it.each([
    { selection: "local", machine: undefined, origin: "t1", split: "t2" },
    { selection: "ssh:fixture-box", machine: "fixture-box", origin: "fixture-box/t1", split: "fixture-box/t2" },
  ])("New terminal uses the shared pane controls and exact attach keys on $selection", async ({ selection, machine, origin, split }) => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("DragEvent", MouseEvent);
    const previousSelection = useStudioTarget.getState().selection;
    const previousTabs = useTabs.getState();
    const previousApi = useConnection.getState().api;
    useConnection.setState({ api: null });
    useStudioTarget.setState({ selection });
    useTabs.setState({ tabs: [], activeTabId: null });
    let creates = 0;
    const facts = [origin, split].map((id, index) => ({
      id, title: "fixture@host:~", terminalName: index ? "Fixture helper" : "Fixture shell",
      space: { id: "fixture-space", name: "Fixture workspace" }, status: "idle", statusAt: null, turn: 0, seenTurn: null, finished: false,
    }));
    vi.mocked(invoke).mockImplementation(async (channel) => {
      switch (channel) {
        case "local-terminal:watch": return { status: "ready", terminals: facts };
        case "local-terminal:machines": return { status: "ready", machines: machine ? [{ name: machine, target: "operator@fixture.test", state: "connected", temporary: false }] : [] };
        case "local-terminal:agents": return { status: "unavailable" };
        case "local-terminal:create": return { status: "ready", id: creates++ === 0 ? origin : split };
        default: return { value: null };
      }
    });
    try {
      render(<DesktopStudioRoot onViewChange={vi.fn()} />);
      const studio = within(screen.getByTestId("studio-root"));
      const opener = studio.getByTestId("studio-new-menu");
      await act(async () => { fireEvent.pointerDown(opener, { button: 0, ctrlKey: false, pointerType: "mouse" }); });
      const menuId = opener.getAttribute("aria-controls");
      expect(menuId).toBeTruthy();
      const portal = document.getElementById(menuId!);
      expect(portal).toBeVisible();
      const newTerminal = within(portal!).getByTestId("studio-new-terminal");
      expect(newTerminal).toHaveAttribute("role", "menuitem");
      expect(newTerminal).not.toHaveAttribute("aria-disabled", "true");
      await act(async () => { fireEvent.click(newTerminal); });
      if (!machine) {
        expect(creates).toBe(0);
        const shell = await within(portal!).findByTestId("studio-terminal-shell");
        expect(shell).toBeVisible();
        expect(shell).not.toHaveAttribute("aria-disabled", "true");
        await act(async () => { fireEvent.click(shell); });
      } else {
        expect(screen.queryByTestId("studio-terminal-shell")).toBeNull();
      }
      await waitFor(() => expect(sessionsShown()).toEqual([`local:${origin}`]));
      const source = terminals()[0]!;
      expect(source).toHaveAttribute("data-focused", "true");
      expect(invoke).toHaveBeenCalledWith("local-terminal:create", { cols: 100, rows: 30, ...(machine ? { machine } : {}) });
      expect(source.closest("[data-terminal-pane-layout]")).not.toBeNull();
      expect(studio.getByRole("button", { name: /^Open Space Fixture workspace on / })).toBeVisible();
      expect(studio.getByRole("region", { name: "Fixture shell" })).toContainElement(source);

      fireEvent.click(studio.getByRole("button", { name: /^Split right pane / }));
      await waitFor(() => expect(sessionsShown()).toEqual([`local:${origin}`, `local:${split}`]));
      const sibling = terminals()[1]!;
      const originalPane = paneOf(`local:${origin}`);
      const siblingPane = paneOf(`local:${split}`);
      expect(sibling).toHaveAttribute("data-focused", "true");
      expect(vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "local-terminal:create").map(([, request]) => request)).toEqual(
        Array.from({ length: 2 }, () => ({ cols: 100, rows: 30, ...(machine ? { machine } : {}) })),
      );

      const divider = studio.getByRole("separator", { name: "Resize panes" });
      fireEvent.keyDown(divider, { key: "ArrowRight" });
      expect(divider).toHaveAttribute("aria-valuenow", "55");
      fireEvent.click(within(originalPane).getByRole("button", { name: /^Move / }));
      expect(source).toHaveAttribute("data-focused", "true");
      fireEvent.click(within(originalPane).getByRole("button", { name: /^Zoom pane / }));
      expect(siblingPane).toHaveAttribute("aria-hidden", "true");
      fireEvent.click(within(originalPane).getByRole("button", { name: /^Restore pane / }));
      expect(siblingPane).not.toHaveAttribute("aria-hidden");
      expect(terminals()).toEqual([source, sibling]);

      fireEvent.dragStart(within(siblingPane).getByRole("button", { name: /^Move / }));
      vi.spyOn(originalPane, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 200));
      fireEvent.dragOver(originalPane, { clientX: 1, clientY: 100 });
      fireEvent.drop(originalPane);
      expect(terminals()).toEqual([sibling, source]);

      const reopened = useTabs.getState().activeTabId!;
      const activeTab = within(studio.getByRole("tablist", { name: "Session tabs" })).getByRole("tab", { selected: true });
      act(() => { useTabs.getState().openTab({ kind: "work", route: "chat", title: "Another tab" }); });
      fireEvent.click(activeTab);
      expect(useTabs.getState().activeTabId).toBe(reopened);
      expect(terminals()).toEqual([sibling, source]);
      expect(creates).toBe(2);
    } finally {
      cleanup();
      useConnection.setState({ api: previousApi });
      useStudioTarget.setState({ selection: previousSelection });
      useTabs.setState(previousTabs);
      vi.unstubAllGlobals();
    }
  });

  it("splits only the focused pane of the Studio tab named in a palette request", async () => {
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    const request = (tabId: string) => window.dispatchEvent(new CustomEvent("matrix:studio-split-focused-pane", { detail: tabId }));
    act(() => request("another-tab"));
    expect(create).not.toHaveBeenCalled();
    act(() => request("tab-1"));
    await waitFor(() => expect(sessionsShown()).toEqual([ORIGIN, session(2)]));
    expect(create).toHaveBeenCalledOnce();
    expect(focusedSession()).toBe(session(2));
  });

  it("⌘D splits right: a new terminal on the same computer opens beside the focused one and takes focus", async () => {
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    expect(sessionsShown()).toEqual([ORIGIN]);
    expect(terminals()[0]).toHaveAttribute("data-hosts-panes", "true");

    await act$(ORIGIN, { type: "split", direction: "right" });

    await waitFor(() => expect(sessionsShown()).toEqual([ORIGIN, session(2)]));
    expect(create).toHaveBeenCalledWith(api);
    expect(focusedSession()).toBe(session(2));
    // Side by side: the new pane starts halfway across, both share the full height.
    expect(paneOf(session(2)).getAttribute("style")).toContain("left: calc(50%");
    expect(paneOf(session(2)).getAttribute("style")).toContain("top: calc(0%");
    // The pane header's controls follow the focused pane; the original keeps its shared live attachment.
    expect(terminals()[0]).toHaveAttribute("data-controls", "none");
    expect(terminals()[1]).toHaveAttribute("data-controls", "header");
    expect(terminals()[0]).toHaveAttribute("data-manager", "shared");
    expect(terminals()[1]).toHaveAttribute("data-manager", "own");
  });

  // Lead (L10.2): a terminal row's Open to the side shows that terminal beside the focused pane, starting nothing new;
  // asked again it only focuses it; another tab's request leaves this tab alone.
  it("Open to the side shows an existing terminal beside the focused pane", async () => {
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    act(() => useStudioPaneTrees.getState().requestBeside("tab-1", session(7)));
    await waitFor(() => expect(sessionsShown()).toEqual([ORIGIN, session(7)]));
    expect(create).not.toHaveBeenCalled();
    expect(focusedSession()).toBe(session(7));
    expect(useStudioPaneTrees.getState().besideRequest).toBeNull();
    await act$(session(7), { type: "focus", direction: "left" });
    act(() => useStudioPaneTrees.getState().requestBeside("tab-1", session(7)));
    await waitFor(() => expect(focusedSession()).toBe(session(7)));
    expect(sessionsShown()).toEqual([ORIGIN, session(7)]);
    act(() => useStudioPaneTrees.getState().requestBeside("tab-2", session(9)));
    expect(sessionsShown()).toEqual([ORIGIN, session(7)]);
  });

  // Figma 19.5: right-click a pane opens its menu; Split right splits that pane like ⌘D.
  it("right-click opens the Figma pane menu; Split right splits that pane", async () => {
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    fireEvent.contextMenu(terminals()[0]!);
    const menu = await screen.findByRole("menu", { name: "Pane" });
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent?.replace(/[⌘⇧]|Ctrl\+|Shift\+|[A-Z]$/g, ""))).toEqual(["Split right", "Split down", "Clear scrollback"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Split right/ }));
    await waitFor(() => expect(sessionsShown()).toEqual([ORIGIN, session(2)]));
  });

  it("applies the canonical Paper look to the selected Studio pane and clears it from its menu", async () => {
    flags.terminalLooks = true;
    const side = session(2);
    const right = { name: side, workspaceId: WS, tabId: `tt_${hex(2)}`, revision: 3, workspaceRevision: 7,
      incarnation: `ti_${hex(2)}`, cwd: "", themeOverrideId: "paper" } as ShellSessionSummary;
    useShellSessions.setState({ sessions: [right] });
    const resetTab = { id: right.tabId, name: "Paper pane", cwd: "", incarnation: right.incarnation, revision: 4, status: "running" };
    api.patch.mockResolvedValue({ tab: resetTab });
    api.get.mockResolvedValue({ workspaces: [{ id: WS, revision: 7, scope: "main", tabs: [resetTab] }] });
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    act(() => useStudioPaneTrees.getState().requestBeside("tab-1", side));
    await waitFor(() => expect(terminals()).toHaveLength(2));
    expect(terminals()[0]).not.toHaveAttribute("data-pane-background");
    expect(terminals()[1]).toHaveAttribute("data-pane-background", "#F4EFE4");
    fireEvent.contextMenu(terminals()[1]!);
    const theme = await screen.findByRole("menuitem", { name: "Theme" });
    fireEvent.keyDown(theme, { key: "ArrowRight" });
    const reset = await screen.findByRole("menuitemradio", { name: /Use default/ });
    fireEvent.click(reset);
    await waitFor(() => expect(terminals()[1]).not.toHaveAttribute("data-pane-background"));
    expect(api.patch).toHaveBeenCalledExactlyOnceWith(`/api/terminal/workspaces/${WS}/tabs/${right.tabId}/ui-state`,
      { themeOverrideId: null, baseRevision: 3, expectedIncarnation: right.incarnation });
    await waitFor(() => expect(useShellSessions.getState().sessions[0]?.revision).toBe(4));
  });

  // Hamed 2026-12-13 (Figma 19.5): This computer, SSH and Herdr panes have no server revision, so their pane menu
  // had no Theme. The override is kept on this computer; Edit themes opens Settings › Terminal.
  it("offers the pane Theme for a pane without a server revision and keeps the choice on this computer", async () => {
    flags.terminalLooks = true;
    useShellSessions.setState({ sessions: [] });
    useLocalPaneThemes.setState({ overrides: {} });
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    const pane = terminals()[0]!;
    fireEvent.contextMenu(pane);
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Theme" }), { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Paper" }));
    await waitFor(() => expect(pane).toHaveAttribute("data-pane-background", "#F4EFE4"));
    expect(useLocalPaneThemes.getState().overrides[ORIGIN]).toBe("paper");
    expect(api.patch).not.toHaveBeenCalled();
    fireEvent.contextMenu(pane);
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Theme" }), { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Use default/ }));
    await waitFor(() => expect(pane).not.toHaveAttribute("data-pane-background"));
    expect(useLocalPaneThemes.getState().overrides).toEqual({});
  });

  it("keeps the mounted Electron pane's chosen Paper look through a revision conflict", async () => {
    flags.terminalLooks = true;
    const right = { name: ORIGIN, workspaceId: WS, tabId: `tt_${hex(1)}`, revision: 3, workspaceRevision: 7,
      incarnation: `ti_${hex(2)}`, cwd: "", themeOverrideId: "matrix-night" } as ShellSessionSummary;
    useShellSessions.setState({ sessions: [right] });
    const winningTab = { id: right.tabId, name: "Main", cwd: "", incarnation: right.incarnation, revision: 4, status: "running",
      uiState: { themeOverrideId: "matrix-night" } };
    api.patch.mockRejectedValue(new AppError("unknown", { httpStatus: 409 }));
    api.get.mockResolvedValue({ workspaces: [{ id: WS, revision: 7, scope: "main", tabs: [winningTab] }] });
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    const original = terminals()[0]!;
    fireEvent.contextMenu(original);
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Theme" }), { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Paper" }));
    expect(original).toHaveAttribute("data-pane-background", "#F4EFE4");
    await waitFor(() => expect(notify).toHaveBeenCalledWith(
      "Changed on another device", expect.objectContaining({ cancel: expect.objectContaining({ label: "Use theirs" }) }),
    ));
    expect(original).toHaveAttribute("data-pane-background", "#F4EFE4");
    act(() => { notify.mock.calls[0]?.[1].cancel.onClick(); });
    expect(original).not.toHaveAttribute("data-pane-background", "#F4EFE4");
    expect(terminals()[0]).toBe(original);
  });

  it("keeps each Herdr pane's status and child detail, and Close hides only that pane", async () => {
    const describe = (terminal: string) => terminal === ORIGIN
      ? { title: "fix-ci", agent: "claude", status: "working" as const, stale: true, explain: ["Working reported by Claude"], children: [{ id: session(2), title: "tests", status: "done" as const }] }
      : { title: "tests", status: "done" as const };
    render(<StudioPaneDescribeContext.Provider value={describe}><StudioTab tab={tab()} slot={document.createElement("span")} /></StudioPaneDescribeContext.Provider>);
    await act$(ORIGIN, { type: "split", direction: "right" });
    const original = within(await screen.findByRole("region", { name: "fix-ci" }));
    expect(original.getByRole("img", { name: "Claude Code" })).toBeInTheDocument();
    expect(original.getByRole("img", { name: "Working" })).toHaveAttribute("data-stale", "true");
    expect(original.getByRole("button", { name: "Working status details" })).toHaveAccessibleDescription(/Working reported by Claude/);
    const childDetails = original.getByRole("button", { name: "1 agent started here" });
    act(() => childDetails.focus());
    expect(screen.getByRole("tooltip")).toHaveTextContent("tests · Done");
    const split = within(await screen.findByRole("region", { name: "tests" }));
    expect(split.queryByRole("button", { name: /started here/ })).toBeNull();
    fireEvent.click(split.getByRole("button", { name: "Close pane tests" }));
    await waitFor(() => expect(sessionsShown()).toEqual([ORIGIN]));
  });

  // Launch item: a split pane whose agent hit a usage limit offers "Choose another account" in its own header.
  it("offers Choose another account in the split pane at a usage limit only", async () => {
    const opened: unknown[] = [];
    const unbind = studioHost.bind({ openTab: () => undefined, openSettings: (pageId, options) => opened.push([pageId, options]) });
    const describe = (terminal: string) => (terminal === ORIGIN
      ? { title: "fix-ci", agent: "claude", status: "working" as const }
      : { title: "tests", agent: "codex", status: "needs-you" as const, kind: "limit" as const });
    render(<StudioPaneDescribeContext.Provider value={describe}><StudioTab tab={tab()} slot={document.createElement("span")} /></StudioPaneDescribeContext.Provider>);
    await act$(ORIGIN, { type: "split", direction: "right" });
    const side = within(await screen.findByRole("region", { name: "tests" }));
    expect(within(screen.getByRole("region", { name: "fix-ci" })).queryByRole("button", { name: "Choose another account" })).toBeNull();
    fireEvent.click(side.getByRole("button", { name: "Choose another account" }));
    unbind();
    expect(opened).toEqual([["agents-providers", { pool: "codex" }]]);
  });

  it("⌘⇧D splits down: the new pane sits below", async () => {
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    await act$(ORIGIN, { type: "split", direction: "down" });
    await waitFor(() => expect(sessionsShown()).toHaveLength(2));
    expect(paneOf(session(2)).getAttribute("style")).toContain("top: calc(50%");
    expect(paneOf(session(2)).getAttribute("style")).toContain("left: calc(0%");
  });

  it("starts the new terminal in the same workspace and folder when the focused one's folder is known", async () => {
    useShellSessions.setState({ sessions: [{ name: ORIGIN, workspaceId: WS, tabId: `tt_${hex(1)}`, cwd: "projects/app" } as ShellSessionSummary] });
    api.post.mockResolvedValue({ tab: { id: `tt_${hex(9)}`, name: "Terminal" } });
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    await act$(ORIGIN, { type: "split", direction: "right" });
    await waitFor(() => expect(sessionsShown()).toEqual([ORIGIN, session(9)]));
    // Named after the folder it starts in, not "Terminal" or a random handle.
    expect(api.post).toHaveBeenCalledWith(`/api/terminal/workspaces/${WS}/tabs`, { name: "app", cwd: "projects/app" });
    expect(create).not.toHaveBeenCalled();
    // The sidebar lists it at once.
    expect(useShellSessions.getState().sessions.some((entry) => entry.name === session(9))).toBe(true);
  });

  it("numbers the split terminal's folder name past the terminals the sidebar lists", async () => {
    useShellSessions.setState({ sessions: [{ name: ORIGIN, workspaceId: WS, tabId: `tt_${hex(1)}`, cwd: "projects/app", subtitle: "App" } as ShellSessionSummary] });
    api.post.mockResolvedValue({ tab: { id: `tt_${hex(9)}`, name: "app-2" } });
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    await act$(ORIGIN, { type: "split", direction: "right" });
    await waitFor(() => expect(sessionsShown()).toEqual([ORIGIN, session(9)]));
    expect(api.post).toHaveBeenCalledWith(`/api/terminal/workspaces/${WS}/tabs`, { name: "app-2", cwd: "projects/app" });
  });

  it("a This Mac terminal splits with another This Mac terminal", async () => {
    vi.mocked(invoke).mockResolvedValue({ status: "ready", id: "t2" } as never);
    render(<StudioTab tab={tab("local:t1")} slot={document.createElement("span")} />);
    await act$("local:t1", { type: "split", direction: "right" });
    await waitFor(() => expect(sessionsShown()).toEqual(["local:t1", "local:t2"]));
    expect(invoke).toHaveBeenCalledWith("local-terminal:create", { cols: 100, rows: 30 });
    expect(create).not.toHaveBeenCalled();
  });

  it("asks in the SSH split pane and ends only its named terminal", async () => {
    const source = tab("local:box/t1");
    const onClose = vi.fn();
    const computer = { name: "box", kind: "ssh" as const, connection: "connected" as const };
    useTabs.setState({ tabs: [source], activeTabId: source.id });
    useStudioTabsView.getState().setMounted(true);
    try {
      render(<StudioTerminalPane sharedChrome tabId={source.id} computer={computer} title="shell" onClose={onClose}
        describe={(name) => ({ title: name, program: name.endsWith("/t2") ? { name: "vim" } : null })}>
        <InStudioPaneContext.Provider value><TabPane tab={source} active /></InStudioPaneContext.Provider>
      </StudioTerminalPane>);
      vi.mocked(invoke).mockResolvedValueOnce({ status: "ready", id: "box/t2" } as never);
      await act$("local:box/t1", { type: "split", direction: "right" });
      const second = paneOf("local:box/t2");
      fireEvent.click(within(second).getByRole("button", { name: /^Close pane/ }));
      expect(within(second).getByRole("alertdialog")).toHaveTextContent("vim is still running.");
      expect(within(paneOf("local:box/t1")).queryByRole("alertdialog")).toBeNull();
      vi.mocked(invoke).mockResolvedValueOnce({ ok: true });
      fireEvent.click(within(second).getByRole("button", { name: "End" }));
      await waitFor(() => expect(sessionsShown()).toEqual(["local:box/t1"]));
      expect(invoke).toHaveBeenCalledWith("local-terminal:kill", { id: "box/t2" });
      expect(onClose).not.toHaveBeenCalled();
    } finally { useStudioTabsView.getState().setMounted(false); }
  });

  it("an SSH terminal splits on the same machine", async () => {
    vi.mocked(invoke).mockResolvedValue({ status: "ready", id: "box/t2" } as never);
    render(<StudioTab tab={tab("local:box/t1")} slot={document.createElement("span")} />);
    await act$("local:box/t1", { type: "split", direction: "down" });
    await waitFor(() => expect(sessionsShown()).toEqual(["local:box/t1", "local:box/t2"]));
    expect(invoke).toHaveBeenCalledWith("local-terminal:create", { cols: 100, rows: 30, machine: "box" });
  });

  it("close hides the focused pane (its terminal keeps running) and focus moves to its neighbour", async () => {
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    await act$(ORIGIN, { type: "split", direction: "right" });
    await waitFor(() => expect(sessionsShown()).toHaveLength(2));
    await act$(session(2), { type: "close" });
    expect(sessionsShown()).toEqual([ORIGIN]);
    expect(focusedSession()).toBe(ORIGIN);
    expect(terminals()[0]).toHaveAttribute("data-controls", "header");
    // The last pane stays.
    await act$(ORIGIN, { type: "close" });
    expect(sessionsShown()).toEqual([ORIGIN]);
  });

  it("focus moves between panes", async () => {
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    await act$(ORIGIN, { type: "split", direction: "right" });
    await waitFor(() => expect(focusedSession()).toBe(session(2)));
    await act$(session(2), { type: "focus", direction: "left" });
    expect(focusedSession()).toBe(ORIGIN);
  });

  it("zoom shows the focused pane alone and restores", async () => {
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    await act$(ORIGIN, { type: "split", direction: "right" });
    await waitFor(() => expect(sessionsShown()).toHaveLength(2));
    await act$(session(2), { type: "fullscreen" });
    expect(paneOf(ORIGIN)).toHaveAttribute("aria-hidden", "true");
    expect(paneOf(session(2)).getAttribute("style")).toContain("left: calc(0%");
    await act$(session(2), { type: "fullscreen" });
    expect(paneOf(ORIGIN)).not.toHaveAttribute("aria-hidden");
  });

  it("keeps the panes when the tab remounts (Desktop ↔ Studio switch)", async () => {
    const view = render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    await act$(ORIGIN, { type: "split", direction: "right" });
    await waitFor(() => expect(sessionsShown()).toHaveLength(2));
    view.unmount();
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    expect(sessionsShown()).toEqual([ORIGIN, session(2)]);
  });

  it("says so calmly when a split cannot start a terminal", async () => {
    create.mockResolvedValueOnce(null);
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    await act$(ORIGIN, { type: "split", direction: "right" });
    expect(await screen.findByRole("status")).toHaveTextContent("Couldn't start a terminal");
    expect(sessionsShown()).toEqual([ORIGIN]);
  });

  it("refuses a split past the pane cap with an inline notice", async () => {
    render(<StudioTab tab={tab()} slot={document.createElement("span")} />);
    for (let n = 1; n < 16; n += 1) {
      const focused = focusedSession()!;
      await act$(focused, { type: "split", direction: n % 2 ? "right" : "down" });
      await waitFor(() => expect(sessionsShown()).toHaveLength(n + 1));
    }
    await act$(focusedSession()!, { type: "split", direction: "right" });
    expect(await screen.findByRole("status")).toHaveTextContent("16 panes");
    expect(create).toHaveBeenCalledTimes(15);
  });

  it("routes Cmd+F to the focused pane only", async () => {
    const slot = document.createElement("span");
    const view = render(<StudioTab tab={tab()} slot={slot} find={1} />);
    expect(terminals()[0]).toHaveAttribute("data-find", "1");
    await act$(ORIGIN, { type: "split", direction: "right" });
    await waitFor(() => expect(sessionsShown()).toHaveLength(2));
    view.rerender(<StudioTab tab={tab()} slot={slot} find={2} />);
    expect(terminals()[0]).toHaveAttribute("data-find", "1");
    expect(terminals()[1]).toHaveAttribute("data-find", "2");
  });

  it("Desktop and Canvas keep a single terminal with no client panes", () => {
    render(<TabPane tab={tab()} active />);
    expect(terminals()).toHaveLength(1);
    expect(terminals()[0]).toHaveAttribute("data-hosts-panes", "false");
    expect(terminals()[0]).toHaveAttribute("data-controls", "floating");
  });
});

describe("⌘D while a hosted terminal has the keyboard", () => {
  function controls(sessionName: string, onPaneAction: (action: TerminalPaneAction) => void) {
    // Built once: fresh refs on every render would rebuild the transport each time.
    const props = {
      api: null, sessionName, active: true, socketState: "attached" as const, writable: true, isMac: true,
      attachmentRef: { current: null }, termRef: { current: { focus: vi.fn(), scrollToTop: vi.fn(), scrollToBottom: vi.fn() } },
      onPaneAction,
    };
    return renderHook(() => useDesktopTerminalControls(props));
  }

  it.each([["a This Mac terminal", "local:t1"], ["a Herdr terminal", `${HERDR_TERMINAL_WORKSPACE_ID}:tt_${hex(3)}`], ["a computer terminal", ORIGIN]])(
    "reaches the pane host for %s", async (_label, sessionName) => {
      const onPaneAction = vi.fn();
      const { result } = controls(sessionName, onPaneAction);
      await act(async () => { result.current.handleKeyEvent(new KeyboardEvent("keydown", { key: "d", code: "KeyD", metaKey: true })); });
      await act(async () => { result.current.handleKeyEvent(new KeyboardEvent("keydown", { key: "D", code: "KeyD", metaKey: true, shiftKey: true })); });
      expect(onPaneAction.mock.calls).toEqual([[{ type: "split", direction: "right" }], [{ type: "split", direction: "down" }]]);
    },
  );
});

function sessionTabs() {
  const button = screen.queryByRole("button", { name: "Show open tabs" });
  if (button) fireEvent.click(button);
  return within(screen.getByRole("tablist", { name: "Session tabs" }));
}
