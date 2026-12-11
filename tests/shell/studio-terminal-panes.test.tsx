// @vitest-environment jsdom
// Spec 2706 "Panes", Figma 3b.1 / 19.5: in the Studio Terminal tab, split, close, zoom and focus drive the Terminal
// app's own pane tree (Matrix splits are client-side views), and New terminal starts a new terminal.
// Faults detected: Ctrl+Shift+D / Split right going to the retired server /pane-actions route (toast, no split);
// a split pane with no terminal behind it; "New terminal" reattaching the last terminal instead of creating one.
import React, { useContext, useEffect, useRef, useState } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalPaneAction } from "@matrix-os/contracts";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { registerStudioBuiltins, studioCommands, useStudioChordKeys } from "@matrix-os/ui/studio";
import { ComputerBindingContext, createComputerBindingStore } from "@matrix-os/ui/computers";
import { getGatewayUrl } from "../../shell/src/lib/gateway.js";
import type { HostedWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding.js";

vi.mock("@clerk/nextjs", () => { const getToken = async () => null; return { useAuth: () => ({ getToken, userId: "fixture-owner", sessionId: "fixture-session" }) }; });

// Keep the real WebStudio navigation, covered pane, and terminal surface. Stub expensive Settings contents.
vi.mock("@/components/Settings", () => ({ Settings: ({ open }: { open: boolean }) => open ? <p>Settings content</p> : null }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => undefined }));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));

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
import { openNewWebTerminal, renameWebTerminal } from "../../shell/src/components/studio/use-web-studio-terminals.js";
import { useWebEndTerminalRequest } from "../../shell/src/components/studio/web-end-terminal";
import { closeStudioFocusedPane, dispatchStudioOpenBeside } from "../../shell/src/components/terminal/studio-client-panes.js";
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
  it("routes F2 to the verified focused pane and retires a deferred rename on switch", async () => {
    const { windows, focusedWindowId } = useWindowManager.getState();
    const id = "studio-terminal";
    const documentGatewayUrl = getGatewayUrl();
    const gatewayUrl = `${documentGatewayUrl}/vm/main/~runtime/main`;
    const patch = vi.fn(async () => json({}));
    let preflight: Promise<void> = Promise.resolve();
    const requestWhen = vi.fn<HostedWebTerminalBinding["requestWhen"]>(async (path, init, current) => {
      await preflight;
      return current() ? patch(`${gatewayUrl}${path}`, init) : null;
    });
    const binding: HostedWebTerminalBinding = {
      computerId: "computer:main", kind: "hosted", generation: 1, signal: new AbortController().signal,
      target: { ownerId: "fixture-owner", machineId: "fixture-machine", runtimeSlot: "main" },
      gatewayUrl, documentGatewayUrl, request: vi.fn(), requestWhen,
    };
    const bindingSource = createComputerBindingStore({ status: "bound", binding });
    useWindowManager.setState({ windows: [{ id, title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1,
      minimized: false, zIndex: 1 }], focusedWindowId: id });
    function Host() {
      useStudioChordKeys({ host: "web", sidebar: vi.fn(), rightPanel: vi.fn(), view: vi.fn(), isFlagOn: () => true });
      return <StudioPaneChromeContext.Provider value={{ ...chrome, windowId: id, terminalBindingGeneration: binding.generation,
        presenceOf: () => ({ status: "idle", agent: null, activity: null }), rename: vi.fn(),
        prepareRename: (sessionId: string, current: () => boolean) => (name: string) => {
          void renameWebTerminal(sessionId, name, 1, { binding, isCurrent: current });
        },
      }}>
        <TerminalApp launchTargetId={id} embeddedChrome sessionList={false} />
      </StudioPaneChromeContext.Provider>;
    }
    try {
      render(<ComputerBindingContext.Provider value={bindingSource}><Host /></ComputerBindingContext.Provider>);
      await settle();
      act(() => dispatchStudioOpenBeside(NEW_REF_KEY, id));
      await settle();
      const pane = document.querySelector(`[data-terminal="${NEW_REF_KEY}"]`)! as HTMLElement;
      expect(fireEvent.keyDown(within(pane).getByRole("textbox"), { key: "F2" })).toBe(false);
      const input = within(pane).getByRole("textbox", { name: "Rename terminal" });
      expect(document.activeElement).toBe(input);
      fireEvent.change(input, { target: { value: "Focused sibling" } });
      await act(async () => fireEvent.submit(input.closest("form")!));
      expect(patch).toHaveBeenCalledExactlyOnceWith(`${gatewayUrl}/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${NEW_TAB_ID}`,
        expect.objectContaining({ method: "PATCH", body: { name: "Focused sibling", baseRevision: 1 } }));

      const deferred = Promise.withResolvers<void>();
      preflight = deferred.promise;
      fireEvent.keyDown(within(pane).getByRole("textbox"), { key: "F2" });
      const second = within(pane).getByRole("textbox", { name: "Rename terminal" });
      fireEvent.change(second, { target: { value: "Obsolete name" } });
      fireEvent.submit(second.closest("form")!);
      const rename = studioCommands.get("terminal.rename");
      await act(async () => {
        useWindowManager.setState({ focusedWindowId: "another-tab" });
        expect(rename?.canRun?.()).toBe(false);
        deferred.resolve();
      });
      expect(patch).toHaveBeenCalledTimes(1);
    } finally { useWindowManager.setState({ windows, focusedWindowId }); }
  });
  it.each(["covered", "returned"] as const)("retires a mounted Web F2 rename when Settings takes over (%s)", { timeout: 60_000 }, async (scenario) => {
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell,studio_v2_terminals,studio_v2_lifecycle");
    const { WebStudio } = await import("../../shell/src/components/studio/WebStudio");
    registerStudioBuiltins();
    const previousWindows = useWindowManager.getState();
    const id = "studio-settings-rename";
    const documentGatewayUrl = getGatewayUrl();
    const gatewayUrl = `${documentGatewayUrl}/vm/main/~runtime/main`;
    const preflight = Promise.withResolvers<void>();
    const patch = vi.fn(async (_url: string, _init: unknown) => json({}));
    const requestWhen = vi.fn<HostedWebTerminalBinding["requestWhen"]>(async (path, init, current) => {
      await preflight.promise;
      return current() ? patch(`${gatewayUrl}${path}`, init) : null;
    });
    const request = vi.fn(async (path: string) => path.startsWith("/api/terminal/workspaces") ? json({ workspaces: [workspace] }) : json({}));
    const binding: HostedWebTerminalBinding = {
      computerId: "computer:main", kind: "hosted", generation: 1, signal: new AbortController().signal,
      target: { ownerId: "fixture-owner", machineId: "fixture-machine", runtimeSlot: "main" },
      gatewayUrl, documentGatewayUrl, request, requestWhen,
    };
    const bindingSource = createComputerBindingStore({ status: "bound", binding });
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useWindowManager.setState({ windows: [{ id, title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1,
      minimized: false, zIndex: 1 }], focusedWindowId: id });
    try {
      render(<QueryClientProvider client={query}><ComputerBindingContext.Provider value={bindingSource}>
        <WebStudio onViewChange={vi.fn()} />
      </ComputerBindingContext.Provider></QueryClientProvider>);
      await waitFor(() => expect(studioCommands.get("terminal.rename")?.canRun?.()).toBe(true));
      const pane = document.querySelector(`[data-terminal="${REF_KEY}"]`)! as HTMLElement;
      const startRename = (name: string) => {
        expect(fireEvent.keyDown(within(pane).getByRole("textbox"), { key: "F2" })).toBe(false);
        const field = within(pane).getByRole("textbox", { name: "Rename terminal" });
        fireEvent.change(field, { target: { value: name } });
        fireEvent.submit(field.closest("form")!);
      };
      const settings = () => within(screen.getByRole("navigation", { name: "Studio" })).getByRole("button", { name: "Settings" });
      startRename("Covered name");
      expect(requestWhen).toHaveBeenCalledOnce();
      fireEvent.click(settings());
      expect(screen.getByText("Settings content")).toBeTruthy();
      expect(pane.closest("[inert]")).not.toBeNull();
      expect(useWindowManager.getState().focusedWindowId).toBe(id);
      expect(bindingSource.current()).toEqual({ status: "bound", binding });
      if (scenario === "returned") fireEvent.click(settings());
      await act(async () => { preflight.resolve(); });
      expect(patch).not.toHaveBeenCalled();
      if (scenario === "covered") {
        expect(studioCommands.get("terminal.rename")?.canRun?.() ?? false).toBe(false);
        expect(fireEvent.keyDown(document.body, { key: "F2" })).toBe(true);
        fireEvent.click(settings());
      }
      expect(pane.closest("[inert]")).toBeNull();
      startRename("Fresh name");
      await waitFor(() => expect(patch).toHaveBeenCalledExactlyOnceWith(`${gatewayUrl}/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${TAB_ID}`,
        expect.objectContaining({ method: "PATCH", body: { name: "Fresh name", baseRevision: 1 } })));
    } finally {
      cleanup();
      query.clear();
      useWindowManager.setState(previousWindows);
      vi.unstubAllEnvs();
    }
  });
  it.each(["binding", "pane", "herdr"] as const)("uses only the verified Web computer for registered pane commands (%s case)", async (scenario) => {
    const { windows, focusedWindowId } = useWindowManager.getState();
    const id = "studio-terminal";
    const sourceRef = scenario === "herdr" ? `${HERDR_TERMINAL_WORKSPACE_ID}:${TAB_ID}` : REF_KEY;
    const documentGatewayUrl = getGatewayUrl();
    const gatewayUrl = `${documentGatewayUrl}/vm/main/~runtime/main`;
    let releaseCreate: ((response: Response) => void) | undefined;
    const request = vi.fn(async (url: string, _init: unknown) => url.endsWith("/ensure")
      ? json({ workspace }) : json({ tab: tab(NEW_TAB_ID) }, 201));
    const requestWhen = vi.fn<HostedWebTerminalBinding["requestWhen"]>(
      async (path, init, canDispatch) => canDispatch() ? request(`${gatewayUrl}${path}`, init) : null,
    );
    const binding: HostedWebTerminalBinding = {
      computerId: "computer:main", kind: "hosted", generation: 1, signal: new AbortController().signal,
      target: { ownerId: "fixture-owner", machineId: "fixture-machine", runtimeSlot: "main" },
      gatewayUrl, documentGatewayUrl, request: vi.fn(), requestWhen,
    };
    const bindingSource = createComputerBindingStore({ status: "bound", binding });
    useWindowManager.setState({
      windows: [{ id, title: "Terminal", path: "__terminal__", x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }],
      focusedWindowId: id,
    });
    try {
      render(<ComputerBindingContext.Provider value={bindingSource}>
        <StudioPaneChromeContext.Provider value={{ ...chrome, windowId: id, terminalBindingGeneration: binding.generation,
          presenceOf: () => ({ status: "idle", agent: null, activity: null }) }}>
          <TerminalApp launchTargetId={id} initialSessionId={scenario === "herdr" ? sourceRef : undefined} embeddedChrome sessionList={false} />
        </StudioPaneChromeContext.Provider>
      </ComputerBindingContext.Provider>);
      await settle();
      expect(lastTree()).toMatchObject({ type: "pane", sessionId: sourceRef });
      const firstPane = (lastTree() as { id: string }).id;
      const split = studioCommands.get("terminal.split-right");
      expect(split?.canRun?.()).toBe(true);
      document.cookie = "matrix_shell_route=other-computer; Path=/";
      expect(getGatewayUrl()).toBe(documentGatewayUrl);
      await act(async () => split?.run());
      expect(request).toHaveBeenCalledWith(
        `${gatewayUrl}/api/terminal/workspaces/${WORKSPACE_ID}/tabs`,
        expect.objectContaining({ method: "POST" }),
      );
      expect(tabPosts()).toHaveLength(0);
      await settle();
      expect(lastTree()).toMatchObject({ type: "split", children: [
        { sessionId: sourceRef }, { sessionId: NEW_REF_KEY },
      ] });
      if (scenario === "herdr") {
        expect(request).toHaveBeenNthCalledWith(1, `${gatewayUrl}/api/terminal/workspaces/ensure`,
          expect.objectContaining({ method: "POST" }));
        expect(request).toHaveBeenCalledTimes(2);
        return;
      }
      const focus = studioCommands.get("terminal.focus");
      expect(focus?.canRun?.()).toBe(true);
      act(() => focus?.run("left"));
      expect(grid.props.at(-1)?.focusedPaneId).toBe(firstPane);

      act(() => useWindowManager.setState({ focusedWindowId: "another-tab" }));
      expect(split?.canRun?.()).toBe(false);
      await act(async () => split?.run());
      expect(request).toHaveBeenCalledTimes(1);
      expect(studioCommands.get("terminal.focus")).toBeUndefined();

      act(() => useWindowManager.setState({ focusedWindowId: id }));
      const rebound = studioCommands.get("terminal.split-right");
      expect(rebound?.canRun?.()).toBe(true);
      request.mockImplementationOnce(() => new Promise((resolve) => { releaseCreate = resolve; }));
      act(() => rebound?.run());
      expect(request).toHaveBeenCalledTimes(2);
      if (scenario === "binding") {
        act(() => bindingSource.set({ status: "connecting", computerId: "computer:other" }));
        expect(rebound?.canRun?.()).toBe(false);
        await act(async () => rebound?.run());
      } else {
        act(() => lastRun()!(firstPane, { type: "close" }));
        expect(lastTree()).toMatchObject({ type: "pane", sessionId: NEW_REF_KEY });
      }
      await act(async () => releaseCreate?.(json({ tab: tab(OTHER_REF_KEY.split(":")[1]!) }, 201)));
      expect(request).toHaveBeenCalledTimes(2);
      expect(document.querySelector(`[data-bound-ref="${OTHER_REF_KEY}"]`)).toBeNull();
    } finally {
      document.cookie = "matrix_shell_route=; Max-Age=0; Path=/";
      cleanup();
      useWindowManager.setState({ windows, focusedWindowId });
    }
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
    const chromeWithPresence = { ...chrome, presenceOf: () => ({ status: "idle" as const, activity: null, agent: null, program: running ? { name: "vim" } : null }) };
    render(<StudioPaneChromeContext.Provider value={chromeWithPresence}><TerminalApp launchTargetId={targetId} embeddedChrome sessionList={false} /></StudioPaneChromeContext.Provider>);
    await settle();
    const first = (lastTree() as { id: string }).id;
    act(() => lastRun()!(first, { type: "split", direction: "right" }));
    await settle();
    const split = lastTree();
    const request = (id: string) => act(() => closeStudioFocusedPane(id));
    request("background-window");
    expect(lastTree()).toEqual(split);
    request(targetId);
    expect(lastTree()).toMatchObject({ type: "pane", id: first, sessionId: REF_KEY });
    expect(grid.props.at(-1)!.focusedPaneId).toBe(first);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "DELETE")).toEqual([]);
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
