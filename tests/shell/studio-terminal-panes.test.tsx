// @vitest-environment jsdom
// Spec 2706 "Panes", Figma 3b.1 / 19.5: in the Studio Terminal tab, split, close, zoom and focus drive the Terminal
// app's own pane tree (Matrix splits are client-side views), and New terminal starts a new terminal.
// Faults detected: Ctrl+Shift+D / Split right going to the retired server /pane-actions route (toast, no split);
// a split pane with no terminal behind it; "New terminal" reattaching the last terminal instead of creating one.
import React, { useContext, useEffect, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBindingRequest } from "@matrix-os/ui/computers";
import { reduceTerminalEvents } from "@matrix-os/ui/terminal-agents";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalPaneAction } from "@matrix-os/contracts";

vi.mock("@clerk/nextjs", () => { const getToken = async () => null; return { useAuth: () => ({ getToken, userId: "fixture-owner", sessionId: "fixture-session" }) }; });

const grid = vi.hoisted(() => ({ props: [] as Array<{ paneTree: PaneTreeLike; focusedPaneId?: string | null; zoomedPaneId?: string | null }>, run: [] as Array<RunPaneAction | null> }));
type RunPaneAction = (paneId: string, action: TerminalPaneAction) => void;
type PaneTreeLike = { type: "pane"; id: string; sessionId?: string; cwd: string } | { type: "split"; direction: string; children: [PaneTreeLike, PaneTreeLike] };

vi.mock("../../shell/src/components/terminal/PaneGrid.js", () => ({
  PaneGrid: (props: { paneTree: PaneTreeLike; focusedPaneId?: string | null; zoomedPaneId?: string | null }) => {
    grid.props.push(props);
    grid.run.push(useContext(StudioClientPaneActionsContext));
    return <div data-testid="terminal-pane-grid" />;
  },
}));
vi.mock("../../shell/src/components/terminal/WebStudioTerminalLayout.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../shell/src/components/terminal/WebStudioTerminalLayout.js")>();
  return { WebStudioTerminalLayout: (props: React.ComponentProps<typeof real.WebStudioTerminalLayout>) => {
    grid.props.push({ paneTree: props.tab.paneTree, focusedPaneId: props.focusedPaneId, zoomedPaneId: props.zoomedPaneId });
    grid.run.push(useContext(StudioClientPaneActionsContext));
    return <real.WebStudioTerminalLayout {...props} />;
  } };
});
vi.mock("../../shell/src/components/terminal/TerminalPane.js", () => ({
  TerminalPane: (props: { paneId: string; sessionId?: string; focusRequestId: number; isFocused: boolean }) => {
    const [find, setFind] = useState(false);
    const viewport = useRef<HTMLDivElement>(null);
    const textarea = useRef<HTMLTextAreaElement>(null);
    const terminal = useRef({ focus: () => textarea.current?.focus() });
    useTerminalFocusRequest(terminal, props.focusRequestId, props.isFocused, false, viewport);
    useEffect(() => {
      const onInput = (event: Event) => {
        const detail = (event as CustomEvent<TerminalInputEventDetail>).detail;
        if (detail.paneId === props.paneId && detail.action === "search") setFind(true);
      };
      window.addEventListener(TERMINAL_INPUT_EVENT, onInput);
      return () => window.removeEventListener(TERMINAL_INPUT_EVENT, onInput);
    }, [props.paneId]);
    return <div ref={viewport} data-terminal-instance={props.paneId} data-bound-ref={props.sessionId}>
      <textarea ref={textarea} aria-label={`xterm ${props.paneId}`} onKeyDown={(event) => terminalKeys(event.key)} />
      {find ? <TerminalSearchBar searchAddon={searchAddon} theme={searchTheme} isOpen onClose={() => setFind(false)} /> : null}
    </div>;
  },
}));
vi.mock("@/components/projects/ProjectSharing", () => ({ ProjectSharing: () => null }));
vi.mock("@/hooks/useTheme", () => ({
  useTheme: () => ({ name: "matrix-dark", mode: "dark", colors: { background: "#1C2019", foreground: "#F0EFE5", primary: "#9CB77A" }, fonts: { mono: "monospace", sans: "sans-serif" }, radius: "0.75rem" }),
  saveTheme: vi.fn(async () => undefined),
}));
vi.mock("@/stores/terminal-settings", () => {
  const state = { appThemeId: "matrix-dark", themeId: "system", account: null, setAccount: () => undefined, fontSize: 13, fontFamily: "JetBrains Mono", ligatures: true, cursorStyle: "block", smoothScroll: true, cursorBlink: true, setAppThemeId: vi.fn(), setThemeId: vi.fn() };
  const useTerminalSettings = (selector: (value: typeof state) => unknown) => selector(state);
  useTerminalSettings.getState = () => state;
  return { TERMINAL_FONT_FAMILIES: ["JetBrains Mono"], DEFAULT_TERMINAL_THEME_ID: "dark", DEFAULT_TERMINAL_APP_THEME_ID: "matrix-dark", useTerminalSettings };
});

import { useWebPaneSnapshots } from "../../shell/src/stores/studio/web-pane-snapshots";
import { TerminalApp } from "../../shell/src/components/terminal/TerminalApp.js";
import { StudioClientPaneActionsContext, StudioPaneChromeContext } from "../../shell/src/components/terminal/studio-pane-chrome.js";
import { dispatchTerminalPaneAction } from "../../shell/src/components/terminal/terminal-pane-actions.js";
import { useWebTerminalControls } from "../../shell/src/components/terminal/useWebTerminalControls.js";
import { drainTerminalLaunchQueue, enqueueTerminalLaunch } from "../../shell/src/lib/terminal-launch.js";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager.js";
import { openNewWebTerminal } from "../../shell/src/components/studio/use-web-studio-terminals.js";
import { useWebEndTerminalRequest } from "../../shell/src/components/studio/web-end-terminal";
import { WEB_TERMINAL_ENDED, useWebTerminalClose } from "../../shell/src/components/studio/use-web-terminal-close";
import { getGatewayUrl } from "../../shell/src/lib/gateway";
import { webTerminalInventoryKey, type HostedWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding";
import { useTerminalAgentEvents } from "../../shell/src/stores/terminal-agent-events";
import { closeStudioFocusedPane, dispatchStudioOpenBeside, MAX_STUDIO_PANES } from "../../shell/src/components/terminal/studio-client-panes.js";
import { TerminalSearchBar } from "../../shell/src/components/terminal/TerminalSearchBar.js";
import { useTerminalFocusRequest } from "../../shell/src/components/terminal/useTerminalFocusRequest.js";
import { TERMINAL_INPUT_EVENT, type TerminalInputEventDetail } from "../../shell/src/components/terminal/terminal-input-event.js";
import { useTheme } from "../../shell/src/hooks/useTheme.js";
import { webTerminalSessions, webTerminalTitleOf } from "../../shell/src/components/studio/web-studio-terminals.js";

const WORKSPACE_ID = "tws_00000000000000000000000000000001";
const TAB_ID = "tt_00000000000000000000000000000001";
const NEW_TAB_ID = "tt_00000000000000000000000000000002";
const REF_KEY = `${WORKSPACE_ID}:${TAB_ID}`;
const NEW_REF_KEY = `${WORKSPACE_ID}:${NEW_TAB_ID}`;
const OTHER_REF_KEY = `${WORKSPACE_ID}:tt_00000000000000000000000000000003`;

const chrome = { computer: { name: "Main computer", kind: "matrix" as const, connection: "connected" as const }, titleOf: () => null };
const searchTheme = { colors: { foreground: "#f0efe5" } } as ReturnType<typeof useTheme>;
const terminalKeys = vi.fn();
const searchAddon = { findNext: vi.fn(() => true), findPrevious: vi.fn(() => true), clearDecorations: vi.fn() };

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) } as Response;
}
function tab(id: string) {
  return { id, name: "Shell", cwd: "projects", status: "running", revision: 1, createdAt: "2026-12-09T00:00:00.000Z", updatedAt: "2026-12-09T00:00:00.000Z" };
}
const workspace = { id: WORKSPACE_ID, scope: "main", status: "running", revision: 1, tabs: [tab(TAB_ID)], createdAt: "2026-12-09T00:00:00.000Z", updatedAt: "2026-12-09T00:00:00.000Z" };

async function settle(): Promise<void> {
  await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
}
const lastTree = () => grid.props.at(-1)!.paneTree;
const lastRun = () => grid.run.at(-1)!;
const tabPosts = () => vi.mocked(fetch).mock.calls.filter(([input, init]) => String(input).endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST");
const serverPaneCalls = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes("pane"));

beforeEach(() => {
  terminalKeys.mockClear();
  searchAddon.findNext.mockClear();
  grid.props.length = 0;
  grid.run.length = 0;
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/terminal/workspaces")) return json({ workspaces: [workspace] });
    if (url.endsWith("/api/terminal/workspaces/ensure")) return json({ workspace });
    if (url.endsWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs`) && init?.method === "POST") return json({ tab: tab(NEW_TAB_ID) }, 201);
    if (url.includes("/api/terminal/layout") || url.includes("/window-layouts/")) return json({});
    return json({});
  }));
});
afterEach(() => { cleanup(); useWebEndTerminalRequest.getState().clear(); vi.unstubAllGlobals(); });

async function renderStudioTerminal(paneChrome: React.ContextType<typeof StudioPaneChromeContext> = chrome) {
  render(<StudioPaneChromeContext.Provider value={paneChrome}><TerminalApp launchTargetId="studio-terminal" embeddedChrome sessionList={false} /></StudioPaneChromeContext.Provider>);
  await settle();
  expect(lastTree()).toMatchObject({ type: "pane", sessionId: REF_KEY });
  return (lastTree() as { id: string }).id;
}

describe("Studio Terminal tab panes run on the client pane tree", () => {
  it("replaces a generic pane header with the working folder name without changing the attach key", async () => {
    const [session] = webTerminalSessions({ workspaces: [{ ...workspace, tabs: [{ ...tab(TAB_ID), name: "Terminal", cwd: "projects/scratchpad" }] }] });
    await renderStudioTerminal({ ...chrome, titleOf: webTerminalTitleOf(new Map([[REF_KEY, session!]]), new Map(), new Map()) });
    const pane = screen.getByRole("region", { name: "scratchpad" });
    expect(pane.getAttribute("data-terminal")).toBe(REF_KEY);
  });
  it("uses the pane's folder before a missing owner inventory row falls back to the exact ref", async () => {
    await renderStudioTerminal({ ...chrome, titleOf: webTerminalTitleOf(new Map(), new Map(), new Map()) });
    const pane = document.querySelector(`[data-terminal="${REF_KEY}"]`)!;
    expect(pane.getAttribute("aria-label")).toBe("projects");
  });
  it("masks portalled terminal status explanations and children before and after the tooltip opens", async () => {
    await renderStudioTerminal({ ...chrome, presenceOf: () => ({
      agent: "codex", activity: null, status: "needs-you", explain: ["Synthetic approval detail"],
      children: [{ id: "child-fixture", title: "Synthetic child topic", status: "working" }],
    }) });
    const trigger = screen.getByRole("button", { name: "Terminal status details" });
    const tooltip = document.getElementById(trigger.getAttribute("aria-describedby")!)!;
    expect(tooltip.parentElement).toBe(document.body);
    expect(tooltip.hidden).toBe(true);
    for (const label of [/Synthetic approval detail/, /Synthetic child topic/]) {
      expect(within(tooltip).getByText(label).closest(".ph-no-capture")).not.toBeNull();
    }
    fireEvent.focus(trigger);
    expect(screen.getByRole("tooltip")).toBe(tooltip);
    for (const label of [/Synthetic approval detail/, /Synthetic child topic/]) {
      expect(within(tooltip).getByText(label).closest(".ph-no-capture")).not.toBeNull();
    }
  });

  it("keeps typing in Find when opening it on an unselected split", async () => {
    const paneId = await renderStudioTerminal();
    act(() => lastRun()!(paneId, { type: "split", direction: "right" }));
    await settle();
    const pane = document.querySelector<HTMLElement>(`[data-pane="${paneId}"]`)!;
    expect(grid.props.at(-1)?.focusedPaneId).not.toBe(paneId);
    fireEvent.click(within(pane).getByRole("button", { name: "Find in terminal" }));
    const field = within(pane).getByRole("textbox", { name: "Search terminal" });
    expect(grid.props.at(-1)?.focusedPaneId).toBe(paneId);
    const destination = document.activeElement!;
    fireEvent.keyDown(destination, { key: "f" });
    fireEvent.change(destination, { target: { value: "find me" } });
    expect(terminalKeys).not.toHaveBeenCalled();
    expect(destination).toBe(field);
    expect(searchAddon.findNext).toHaveBeenLastCalledWith("find me", { caseSensitive: false });
  });

  it("renames the exact pane from its context menu", async () => {
    const rename = vi.fn();
    const paneId = await renderStudioTerminal({ ...chrome, rename });
    act(() => lastRun()!(paneId, { type: "split", direction: "right" }));
    await settle();
    const pane = document.querySelector<HTMLElement>(`[data-pane="${paneId}"]`)!;
    const body = pane.querySelector(".st-terminal-pane-body")!;
    fireEvent.contextMenu(body, { clientX: 20, clientY: 20, button: 2 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Rename pane/ }));
    const field = within(pane).getByRole("textbox", { name: "Rename terminal" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "Build" } });
    fireEvent.submit(field.closest("form")!);
    expect(rename).toHaveBeenCalledWith(REF_KEY, "Build");
  });

  it("splits the active local pane only for its Terminal window's palette request", async () => {
    const paneId = await renderStudioTerminal();
    const request = (windowId: string) => window.dispatchEvent(new CustomEvent("matrix:studio-split-focused-pane", { detail: windowId }));
    act(() => request("another-window"));
    await settle();
    expect(tabPosts()).toHaveLength(0);
    act(() => request("studio-terminal"));
    await settle();
    expect(tabPosts()).toHaveLength(1);
    expect(lastTree()).toMatchObject({ type: "split", direction: "horizontal", children: [{ id: paneId }, { sessionId: NEW_REF_KEY }] });
  });

  it("Split right starts a new terminal on the same computer and shows it beside the pane", async () => {
    const paneId = await renderStudioTerminal();
    act(() => lastRun()!(paneId, { type: "split", direction: "right" }));
    await settle();
    expect(tabPosts()).toHaveLength(1);
    expect(JSON.parse(String(tabPosts()[0]![1]!.body))).not.toHaveProperty("command");
    // Named after the folder it starts in (the split pane's), not a random two-word handle.
    expect(JSON.parse(String(tabPosts()[0]![1]!.body))).toMatchObject({ name: "projects", cwd: "projects" });
    expect(lastTree()).toMatchObject({ type: "split", direction: "horizontal", children: [{ id: paneId, sessionId: REF_KEY }, { type: "pane", sessionId: NEW_REF_KEY }] });
    const added = (lastTree() as { children: [PaneTreeLike, PaneTreeLike] }).children[1] as { id: string };
    expect(grid.props.at(-1)!.focusedPaneId).toBe(added.id);
    expect(serverPaneCalls()).toEqual([]);
  });

  // Lead (L10.2 on QA): a terminal row's "Open to the side" shows that terminal beside the focused pane (Figma
  // L10.2; Studio splits are client-side views). Faults detected: it starting a new terminal, opening a new tab, or
  // splitting again when the terminal is already on screen.
  it("Open to the side splits the focused pane with that terminal; a second request only focuses it", async () => {
    const paneId = await renderStudioTerminal();
    act(() => dispatchStudioOpenBeside(OTHER_REF_KEY, "studio-terminal"));
    await settle();
    expect(lastTree()).toMatchObject({ type: "split", direction: "horizontal", children: [{ id: paneId, sessionId: REF_KEY }, { type: "pane", sessionId: OTHER_REF_KEY }] });
    const beside = ((lastTree() as { children: [PaneTreeLike, PaneTreeLike] }).children[1] as { id: string }).id;
    expect(grid.props.at(-1)!.focusedPaneId).toBe(beside);
    expect(tabPosts()).toEqual([]);
    act(() => lastRun()!(beside, { type: "focus", direction: "left" }));
    await settle();
    act(() => dispatchStudioOpenBeside(OTHER_REF_KEY, "studio-terminal"));
    await settle();
    expect((lastTree() as { children: unknown[] }).children).toHaveLength(2);
    expect(grid.props.at(-1)!.focusedPaneId).toBe(beside);
    act(() => dispatchStudioOpenBeside(OTHER_REF_KEY, "another-terminal-tab"));
    await settle();
    expect((lastTree() as { children: unknown[] }).children).toHaveLength(2);
  });

  it("Split numbers the folder name past the computer's terminals the Studio already lists", async () => {
    const listed = { ...chrome, terminalNames: () => ["Projects", "projects-2"] };
    render(<StudioPaneChromeContext.Provider value={listed}><TerminalApp launchTargetId="studio-terminal" embeddedChrome sessionList={false} /></StudioPaneChromeContext.Provider>);
    await settle();
    const paneId = (lastTree() as { id: string }).id;
    act(() => lastRun()!(paneId, { type: "split", direction: "right" }));
    await settle();
    expect(JSON.parse(String(tabPosts()[0]![1]!.body))).toMatchObject({ name: "projects-3" });
  });

  it("Split down puts the new pane below", async () => {
    const paneId = await renderStudioTerminal();
    act(() => lastRun()!(paneId, { type: "split", direction: "down" }));
    await settle();
    expect(lastTree()).toMatchObject({ type: "split", direction: "vertical", children: [{ id: paneId }, { sessionId: NEW_REF_KEY }] });
  });

  it("publishes the actual window and focused terminal when a Studio split changes focus", async () => {
    const first = await renderStudioTerminal();
    const focused = () => useWebPaneSnapshots.getState().focusedPanes["studio-terminal"];
    expect(focused()?.terminalRef).toBe(REF_KEY);
    act(() => lastRun()!(first, { type: "split", direction: "right" }));
    await settle();
    expect(focused()?.terminalRef).toBe(NEW_REF_KEY);
    fireEvent.click(screen.getAllByRole("button", { name: /^Move / })[0]!);
    expect(focused()?.terminalRef).toBe(REF_KEY);
  });

  it("Close pane removes a split pane and keeps its terminal running", async () => {
    const paneId = await renderStudioTerminal();
    act(() => lastRun()!(paneId, { type: "split", direction: "right" }));
    await settle();
    const added = ((lastTree() as { children: [PaneTreeLike, PaneTreeLike] }).children[1] as { id: string }).id;
    act(() => lastRun()!(added, { type: "close" }));
    await settle();
    expect(lastTree()).toMatchObject({ type: "pane", id: paneId, sessionId: REF_KEY });
    expect(grid.props.at(-1)!.focusedPaneId).toBe(paneId);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "DELETE")).toEqual([]);
  });

  it.each([false, true])("closes only the focused split pane (program running = %s)", async (running) => {
    const targetId = "studio-terminal";
    const requestCloseTerminal = vi.fn();
    const chromeWithPresence = { ...chrome, endFinalPaneOnClose: true, requestCloseTerminal,
      presenceOf: () => ({ status: "idle" as const, activity: null, agent: null, program: running ? { name: "vim" } : null }) };
    render(<StudioPaneChromeContext.Provider value={chromeWithPresence}><TerminalApp launchTargetId={targetId} embeddedChrome sessionList={false} /></StudioPaneChromeContext.Provider>);
    await settle();
    const first = (lastTree() as { id: string }).id;
    act(() => lastRun()!(first, { type: "split", direction: "right" }));
    await settle();
    const split = lastTree();
    const survivor = document.querySelector(`[data-bound-ref="${REF_KEY}"]`);
    expect(survivor).toBeInstanceOf(HTMLElement);
    const request = (id: string) => act(() => closeStudioFocusedPane(id));
    request("background-window");
    expect(lastTree()).toEqual(split);
    request(targetId);
    expect(lastTree()).toMatchObject({ type: "pane", id: first, sessionId: REF_KEY });
    expect(document.querySelector(`[data-bound-ref="${REF_KEY}"]`)).toBe(survivor);
    expect(grid.props.at(-1)!.focusedPaneId).toBe(first);
    expect(requestCloseTerminal).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "DELETE")).toEqual([]);
  });

  it("V1 focused Close requests guarded End for the final pane and waits for acknowledgment", async () => {
    const requestCloseTerminal = vi.fn();
    const id = "studio-terminal";
    const previousWindows = useWindowManager.getState();
    useWindowManager.setState({ windows: [{ id, title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: id });
    try {
      const pane = await renderStudioTerminal({ ...chrome, windowId: id, endFinalPaneOnClose: true, requestCloseTerminal });
      const attachment = document.querySelector(`[data-bound-ref="${REF_KEY}"]`);
      expect(attachment).toBeInstanceOf(HTMLElement);
      act(() => closeStudioFocusedPane(id));
      expect(requestCloseTerminal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ terminalRef: REF_KEY, paneId: pane, windowId: id }));
      expect(document.querySelector(`[data-bound-ref="${REF_KEY}"]`)).toBe(attachment);
      const { canEnd } = requestCloseTerminal.mock.calls[0]![0];
      expect(canEnd()).toBe(true);
      act(() => useWindowManager.getState().closeWindow(id));
      expect(canEnd()).toBe(false);
    } finally { useWindowManager.setState(previousWindows); }
  });

  it.each(["retry", "replacement", "missed", "missed-ended", "unrelated-ends"] as const)("V1 final pane keeps its attachment while End is pending (%s)", async (scenario) => {
    const id = "studio-terminal";
    const ref = { workspaceId: WORKSPACE_ID, tabId: TAB_ID };
    const incarnation = `ti_${"1".repeat(32)}`;
    const documentGatewayUrl = getGatewayUrl();
    const target = { ownerId: "fixture-owner", machineId: "main", runtimeSlot: "primary" };
    const signal = new AbortController().signal;
    let settleEnd!: (value: Response) => void;
    let response = new Promise<Response>((resolve) => { settleEnd = resolve; });
    const transport = vi.fn(() => response);
    const request = createBindingRequest({ signal, target, transport });
    const binding: HostedWebTerminalBinding = { kind: "hosted", computerId: "computer:primary", signal, target,
      gatewayUrl: `${documentGatewayUrl}/~runtime/primary`, documentGatewayUrl, generation: 1, request,
      requestWhen: async (path, init, current) => current() ? request(path, init) : null };
    const previousWindows = useWindowManager.getState();
    const previousEvents = useTerminalAgentEvents.getState();
    const observe = (birth: string) => useTerminalAgentEvents.setState({ connected: true,
      connectedBindingGeneration: binding.generation, connectedGatewayUrl: binding.gatewayUrl, tabs: {
        [REF_KEY]: { ref, name: "shell", state: "live", cwd: "projects", sidebar: { incarnation: birth, workspaceTab: ref, foreground: { name: "zsh" } } },
      } });
    const client = new QueryClient();
    const listKey = webTerminalInventoryKey("web-studio-terminals", binding);
    client.setQueryData(listKey, [{ name: REF_KEY, incarnation }]);
    function BoundTerminal() {
      const end = useWebTerminalClose(binding);
      return <StudioPaneChromeContext.Provider value={{ ...chrome, windowId: id, terminalBindingGeneration: binding.generation,
        endFinalPaneOnClose: true, requestCloseTerminal: (input) => { void end({ ...input, incarnation }); } }}>
        <TerminalApp launchTargetId={id} embeddedChrome sessionList={false} />
      </StudioPaneChromeContext.Provider>;
    }
    useWindowManager.setState({ windows: [{ id, title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }], focusedWindowId: id });
    try {
      render(<QueryClientProvider client={client}><BoundTerminal /></QueryClientProvider>);
      await settle();
      const attachment = document.querySelector(`[data-bound-ref="${REF_KEY}"]`);
      expect(attachment).toBeInstanceOf(HTMLElement);
      act(() => { observe(incarnation); closeStudioFocusedPane(id); });
      if (scenario === "retry") {
        act(() => closeStudioFocusedPane(id));
        expect(transport).toHaveBeenCalledOnce();
        expect(document.querySelector(`[data-bound-ref="${REF_KEY}"]`)).toBe(attachment);
        await act(async () => { settleEnd(new Response(null, { status: 409 })); });
        expect(document.querySelector(`[data-bound-ref="${REF_KEY}"]`)).toBe(attachment);
        response = Promise.resolve(new Response(null, { status: 204 }));
        await act(async () => { closeStudioFocusedPane(id); });
        expect(transport).toHaveBeenCalledTimes(2);
        expect(useWindowManager.getState().windows.some((window) => window.id === id)).toBe(false);
      } else {
        expect(transport).toHaveBeenCalledOnce();
        const replacement = `ti_${"2".repeat(32)}`;
        if (scenario === "replacement" || scenario === "missed") act(() => observe(replacement));
        if (scenario !== "replacement") {
          act(() => useTerminalAgentEvents.setState((current) => ({
            ...reduceTerminalEvents(current, { type: "missed", seq: 2 }), connectedBindingGeneration: null, connectedGatewayUrl: null,
          })));
          expect(useTerminalAgentEvents.getState().connected).toBe(false);
        }
        if (scenario === "unrelated-ends") {
          act(() => {
            for (let index = 0; index < MAX_STUDIO_PANES; index += 1) {
              window.dispatchEvent(new CustomEvent(WEB_TERMINAL_ENDED, { detail: {
                terminalRef: `${WORKSPACE_ID}:tt_${(100 + index).toString(16).padStart(32, "0")}`, incarnation,
                generation: binding.generation, gatewayUrl: binding.gatewayUrl, documentGatewayUrl,
              } }));
            }
          });
        }
        expect(client.getQueryData(listKey)).toEqual([{ name: REF_KEY, incarnation }]);
        await act(async () => { settleEnd(new Response(null, { status: 204 })); });
        expect(client.getQueryData(listKey)).toEqual([]);
        expect(useWindowManager.getState().windows.some((window) => window.id === id)).toBe(true);
        expect(document.querySelector(`[data-bound-ref="${REF_KEY}"]`)).toBe(attachment);
        if (scenario === "missed") {
          act(() => observe(replacement));
          expect(useWindowManager.getState().windows.some((window) => window.id === id)).toBe(true);
          expect(document.querySelector(`[data-bound-ref="${REF_KEY}"]`)).toBe(attachment);
        }
        if (scenario === "missed-ended" || scenario === "unrelated-ends") {
          act(() => useTerminalAgentEvents.setState((current) => ({
            ...reduceTerminalEvents(current, { type: "snapshot", seq: 3, tabs: [] }), connectedBindingGeneration: binding.generation, connectedGatewayUrl: binding.gatewayUrl,
          })));
          expect(useWindowManager.getState().windows.some((window) => window.id === id)).toBe(false);
        }
      }
    } finally {
      useWindowManager.setState(previousWindows);
      useTerminalAgentEvents.setState(previousEvents);
    }
  });

  it("routes the pane close button, context menu and End shortcut to the exact terminal", async () => {
    const requestCloseTerminal = vi.fn();
    const first = await renderStudioTerminal({ ...chrome, windowId: "studio-terminal", requestCloseTerminal });
    act(() => lastRun()!(first, { type: "split", direction: "right" }));
    await settle();
    const pane = document.querySelector<HTMLElement>(`[data-pane="${first}"]`)!;
    fireEvent.click(within(pane).getByRole("button", { name: /^Close terminal/ }));
    fireEvent.contextMenu(pane.querySelector(".st-terminal-pane-body")!, { clientX: 20, clientY: 20, button: 2 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Close terminal/ }));
    act(() => closeStudioFocusedPane("studio-terminal", true));
    expect(requestCloseTerminal.mock.calls.map(([target]) => target.terminalRef)).toEqual([REF_KEY, REF_KEY, NEW_REF_KEY]);
    expect(lastTree()).toMatchObject({ type: "split" });
  });

  it("closing the last idle setup pane keeps its terminal after the window unmounts", async () => {
    const id = "setup-terminal";
    useWindowManager.setState({ windows: [{ id, title: "Setup", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1, terminalPersistence: "ephemeral" }], focusedWindowId: id });
    const mounted = render(<StudioPaneChromeContext.Provider value={chrome}><TerminalApp launchTargetId={id} persistence="ephemeral" embeddedChrome sessionList={false} /></StudioPaneChromeContext.Provider>);
    await settle();
    // Ephemeral setup starts with an empty pane until a launch arrives.
    await act(async () => { enqueueTerminalLaunch("shell", id); });
    await settle();
    expect(lastTree()).toMatchObject({ type: "pane", sessionId: NEW_REF_KEY });
    act(() => { window.dispatchEvent(new CustomEvent("matrix:studio-close-focused-pane", { detail: id })); });
    expect(useWindowManager.getState().windows.some((w) => w.id === id)).toBe(false);
    mounted.unmount();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "DELETE")).toEqual([]);
  });

  it("zoom shows one pane and restores the split; focus moves by direction", async () => {
    const paneId = await renderStudioTerminal();
    act(() => lastRun()!(paneId, { type: "split", direction: "right" }));
    await settle();
    const split = lastTree();
    const added = ((split as { children: [PaneTreeLike, PaneTreeLike] }).children[1] as { id: string }).id;
    act(() => lastRun()!(paneId, { type: "focus", direction: "right" }));
    await settle();
    expect(grid.props.at(-1)!.focusedPaneId).toBe(added);
    act(() => lastRun()!(added, { type: "focus", direction: "left" }));
    await settle();
    expect(grid.props.at(-1)!.focusedPaneId).toBe(paneId);
    act(() => lastRun()!(added, { type: "fullscreen" }));
    await settle();
    // Zoom keeps the whole tree mounted (Herdr parity) and names the pane shown over the others.
    expect(lastTree()).toEqual(split);
    expect(grid.props.at(-1)!.zoomedPaneId).toBe(added);
    act(() => lastRun()!(added, { type: "fullscreen" }));
    await settle();
    expect(lastTree()).toEqual(split);
    expect(grid.props.at(-1)!.zoomedPaneId).toBeNull();
  });

  it("the pane menu's dispatched actions reach the client tree through the pane's controls", async () => {
    const run = vi.fn();
    renderHook(() => useWebTerminalControls({ paneId: "p1", sessionName: REF_KEY, enabled: true, wsRef: { current: null }, termRef: { current: null } }), {
      wrapper: ({ children }) => <StudioClientPaneActionsContext.Provider value={run}>{children}</StudioClientPaneActionsContext.Provider>,
    });
    act(() => dispatchTerminalPaneAction("p1", { type: "split", direction: "right" }));
    expect(run).toHaveBeenCalledWith("p1", { type: "split", direction: "right" });
    expect(serverPaneCalls()).toEqual([]);
  });

  it("Ctrl+Shift+D in a focused Studio pane splits on the client, not through the server", async () => {
    const run = vi.fn();
    const { result } = renderHook(() => useWebTerminalControls({ paneId: "p1", sessionName: REF_KEY, enabled: true, wsRef: { current: null }, termRef: { current: null } }), {
      wrapper: ({ children }) => <StudioClientPaneActionsContext.Provider value={run}>{children}</StudioClientPaneActionsContext.Provider>,
    });
    await settle();
    act(() => { result.current.handleKeyEvent(new KeyboardEvent("keydown", { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true })); });
    await settle();
    expect(run).toHaveBeenCalledWith("p1", { type: "split", direction: "right" });
    expect(serverPaneCalls()).toEqual([]);
  });

  it("outside Studio the Terminal provides no client pane actions", async () => {
    render(<TerminalApp />);
    await settle();
    expect(lastRun()).toBeNull();
  });
});

describe("Studio New terminal", () => {
  it("a queued plain terminal launch creates a new terminal tab and shows it", async () => {
    await renderStudioTerminal();
    await act(async () => { enqueueTerminalLaunch("shell", "studio-terminal"); for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
    expect(tabPosts()).toHaveLength(1);
    expect(JSON.parse(String(tabPosts()[0]![1]!.body))).not.toHaveProperty("command");
    expect(JSON.parse(String(tabPosts()[0]![1]!.body))).toMatchObject({ name: "projects", cwd: "projects" });
    expect(lastTree()).toMatchObject({ type: "pane", sessionId: NEW_REF_KEY });
  });

  it("renders the new terminal in Studio's shared Herdr pane tree with its exact ref", async () => {
    await renderStudioTerminal();
    await act(async () => { enqueueTerminalLaunch("shell", "studio-terminal"); for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
    const layout = document.querySelector("[data-terminal-pane-layout]");
    expect(layout?.querySelector(`[data-terminal="${NEW_REF_KEY}"]`)).toBeTruthy();
    expect(screen.queryByTestId("terminal-pane-grid")).toBeNull();
  });

  it("keeps the existing terminal instance and ref through split, keyboard resize, move and zoom", async () => {
    const paneId = await renderStudioTerminal();
    const instance = () => document.querySelector(`[data-terminal-instance="${paneId}"]`);
    const original = instance();
    expect(original?.getAttribute("data-bound-ref")).toBe(REF_KEY);
    fireEvent.click(screen.getByRole("button", { name: /Split right pane/ }));
    await settle();
    const separator = screen.getByRole("separator");
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(lastTree()).toMatchObject({ type: "split", ratio: 0.55 });
    expect(instance()).toBe(original);
    const originalPane = document.querySelector(`[data-pane="${paneId}"]`)!;
    const otherPane = Array.from(document.querySelectorAll<HTMLElement>("[data-pane]")).find((pane) => pane !== originalPane)!;
    vi.spyOn(otherPane, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 200));
    fireEvent.dragStart(originalPane.querySelector('[draggable="true"]')!);
    fireEvent(otherPane, new MouseEvent("dragover", { bubbles: true, clientX: 399, clientY: 100 }));
    fireEvent.drop(otherPane);
    expect(lastTree()).toMatchObject({ type: "split", children: [{ sessionId: NEW_REF_KEY }, { sessionId: REF_KEY }] });
    expect(instance()).toBe(original);
    fireEvent.click(Array.from(originalPane.querySelectorAll("button")).find((button) => button.getAttribute("aria-label")?.startsWith("Zoom pane"))!);
    expect(originalPane.getAttribute("data-zoomed")).toBe("true");
    expect(instance()).toBe(original);
  });

  it("New terminal focuses the Terminal tab and queues a plain terminal for it", () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
    useWindowManager.setState({ windows: [{ id: "term-win", title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }] as never, focusedWindowId: null });
    openNewWebTerminal();
    expect(useWindowManager.getState().focusedWindowId).toBe("term-win");
    expect(drainTerminalLaunchQueue("term-win")).toMatchObject([{ action: "shell", command: "", targetId: "term-win" }]);
  });
});
