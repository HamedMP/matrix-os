// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "@desktop/shared/request-session";
import type { LocalTerminalFact } from "@desktop/shared/local-terminals";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { runStudioShortcut } from "@desktop/renderer/src/features/studio/studio-actions";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(), onEvent: vi.fn(() => () => undefined) }));
vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({
  default: ({ sessionName, active, focused }: { sessionName: string; active: boolean; focused: boolean }) =>
    <output data-active={active} data-focused={focused}>{sessionName}</output>,
}));
vi.mock("@desktop/renderer/src/features/mission-control/TabContent", () => ({
  TabPane: ({ tab }: { tab: { title: string } }) => <div>{tab.title}</div>,
  TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

const slot = "owned-7";
const generation = 7;
const workspaceId = `tws_${"1".repeat(32)}`;
const terminalId = (index: number) => `tt_${index.toString(16).padStart(32, "0")}`;
const terminalKey = (index: number) => `${workspaceId}:${terminalId(index)}`;
const native: LocalTerminalFact = { id: "t9", title: "Local shell", program: "zsh", folder: "local-project",
  status: null, statusAt: null, turn: 0, seenTurn: null, finished: false };
let previousConnection: ReturnType<typeof useConnection.getState>;
let previousSessions: ReturnType<typeof useShellSessions.getState>;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  previousConnection = useConnection.getState();
  previousSessions = useShellSessions.getState();
  useTabs.setState({ tabs: [], activeTabId: null });
  useShellSessions.setState({ sessions: [], loading: false, creating: false, error: null });
  vi.mocked(invoke).mockReset().mockImplementation(async (channel) => {
    if (channel === "local-terminal:watch") return { status: "ready", terminals: [native] } as never;
    if (channel === "local-terminal:machines") return { status: "ready", machines: [] } as never;
    if (channel === "local-terminal:create") return { status: "ready", id: native.id } as never;
    return { value: null } as never;
  });
});

afterEach(() => {
  cleanup();
  useConnection.setState(previousConnection);
  useShellSessions.setState(previousSessions);
  vi.unstubAllGlobals();
});

const wireTab = (index: number, name: string, cwd = "projects/matrix-os") => ({ id: terminalId(index), name, cwd, status: "running", revision: 1 });
const createRoute = `/api/terminal/workspaces/${workspaceId}/tabs`;

function runtime({ listed = [], fail = false, hold, holdEnsure }: {
  listed?: ReturnType<typeof wireTab>[]; fail?: boolean; hold?: Promise<Response>; holdEnsure?: Promise<Response>;
} = {}) {
  const reads: string[] = [];
  const writes: { path: string; slot: string | null; session: string | null; body: unknown }[] = [];
  let created = 0;
  const terminalInventory = [...listed];
  const api = createApiClient({ baseUrl: "https://studio-main.fixture.invalid", getRuntimeSlot: () => useConnection.getState().runtimeSlot ?? "primary",
    async fetchFn(url, init) {
      const request = new URL(url);
      if (request.pathname === "/api/system/info") return Response.json({ runtime: { machineId: "fixture-machine", runtimeSlot: slot } });
      if (request.pathname === "/api/v1/studio.spaces.list" && init?.method === "POST") {
        return Response.json({ ok: true, result: { spaces: [] } });
      }
      if (request.pathname === "/api/v1/studio.attention.counts" && init?.method === "POST") {
        return Response.json({ ok: true, result: { archivedTotal: 0, snoozedTotal: 0, archived: {} } });
      }
      if (init?.method === "POST") {
        writes.push({ path: request.pathname, slot: request.searchParams.get("runtime"),
          session: new Headers(init.headers).get(DESKTOP_REQUEST_SESSION_HEADER), body: JSON.parse(String(init.body)) });
        if (request.pathname === "/api/terminal/workspaces/ensure") return holdEnsure ?? Response.json({ workspace: { id: workspaceId, revision: 1 } });
        if (request.pathname === createRoute) {
          created += 1;
          if (hold) return hold;
          if (fail) return Response.json({ error: "Unavailable" }, { status: 503 });
          const tab = wireTab(created, `Shell ${created}`);
          terminalInventory.push(tab);
          return Response.json({ tab });
        }
        if (request.pathname === "/api/projects/mkdir") return Response.json({ path: "projects/release-test" });
      }
      reads.push(request.pathname);
      if (request.pathname === "/api/terminal/workspaces") return Response.json({ workspaces: [{ id: workspaceId, revision: 1, tabs: terminalInventory }] });
      return Response.json({ projects: [] });
    } });
  useConnection.setState({ api, authGeneration: generation, status: "signed-in", userId: "fixture-owner", handle: "fixture", runtimeSlot: slot, platformHost: api.baseUrl });
  return {
    writes, reads, creates: () => writes.filter(({ path }) => path === createRoute),
    finish(index: number) {
      const tab = terminalInventory.find((entry) => entry.id === terminalId(index));
      if (tab) tab.status = "exited";
    },
  };
}

function expectBound(request: { slot: string | null; session: string | null }) {
  expect(request).toMatchObject({ slot, session: desktopRequestSessionKey({ authGeneration: generation, runtimeSlot: slot }) });
}

const activeTab = () => useTabs.getState().tabs.find(({ id }) => id === useTabs.getState().activeTabId);
const openRoot = () => render(<DesktopStudioRoot onViewChange={vi.fn()} />);
const openNewMenu = async (label: string) => {
  const trigger = await screen.findByRole("button", { name: `New in ${label}`, exact: true });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  return within(await screen.findByRole("menu"));
};

describe("ENG-756 Electron root carried behavior", () => {
  it("New terminal creates a session and opens it as one terminal pane; ⌘T does the same", async () => {
    const target = runtime();
    openRoot();
    fireEvent.click(screen.getByRole("button", { name: "New terminal", exact: true }));
    await waitFor(() => expect(activeTab()?.sessionName).toBe(terminalKey(1)));
    act(() => { expect(runStudioShortcut("tabs.new")).toBe(true); });
    await waitFor(() => expect(activeTab()?.sessionName).toBe(terminalKey(2)));
    expect(target.writes.map(({ path }) => path)).toEqual(["/api/terminal/workspaces/ensure", createRoute, "/api/terminal/workspaces/ensure", createRoute]);
    target.writes.forEach(expectBound);
    expect(useTabs.getState().tabs.map(({ kind, sessionName }) => [kind, sessionName])).toEqual([["terminal", terminalKey(1)], ["terminal", terminalKey(2)]]);
    expect(screen.getByText(terminalKey(2))).toHaveAttribute("data-focused", "true");
  });

  it("a tab the user switches to while a new terminal starts stays active; the terminal opens behind it", async () => {
    const hold = Promise.withResolvers<Response>();
    const target = runtime({ hold: hold.promise });
    const chat = useTabs.getState().openTab({ kind: "chat", title: "Saved Chat", chatId: "saved-chat", chatView: "conversation" });
    const start = useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    openRoot();
    act(() => { runStudioShortcut("tabs.new"); });
    await waitFor(() => expect(target.creates()).toHaveLength(1));
    expect(activeTab()?.id).toBe(start);
    fireEvent.click(screen.getByRole("tab", { name: /Chat/ }));
    const observed: (string | null)[] = [];
    const release = useTabs.subscribe((state) => observed.push(state.activeTabId));
    try {
      await act(async () => hold.resolve(Response.json({ tab: wireTab(1, "Delayed shell") })));
      await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(3));
      expect(observed.length).toBeGreaterThan(0);
      expect(new Set(observed)).toEqual(new Set([chat]));
      expect(useTabs.getState().tabs.map(({ id }) => id).slice(0, 2)).toEqual([chat, start]);
      expect(activeTab()).toMatchObject({ kind: "work", workRoute: "chat", chatView: "conversation", chatId: "saved-chat" });
      expectBound(target.creates()[0]!);
    } finally { release(); }
  });

  it("All computers with no This Mac tab: the Matrix computer", async () => {
    const target = runtime();
    openRoot();
    act(() => { runStudioShortcut("tabs.new"); });
    await waitFor(() => expect(activeTab()?.sessionName).toBe(terminalKey(1)));
    expect(target.creates()).toHaveLength(1);
    expectBound(target.creates()[0]!);
    expect(invoke).not.toHaveBeenCalledWith("local-terminal:create", expect.anything());
  });

  it("a computer row's New starts on that row's computer", async () => {
    const target = runtime();
    openRoot();
    fireEvent.click((await openNewMenu("This computer")).getByRole("menuitem", { name: "New terminal", exact: true }));
    await waitFor(() => expect(activeTab()?.sessionName).toBe("local:t9"));
    expect(vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "local-terminal:create"))
      .toEqual([["local-terminal:create", { cols: 100, rows: 30 }]]);
    expect(target.creates()).toEqual([]);
    fireEvent.click(screen.getByRole("option", { name: /This computer/ }));
    fireEvent.click((await openNewMenu("Main computer")).getByRole("menuitem", { name: "New terminal", exact: true }));
    await waitFor(() => expect(activeTab()?.sessionName).toBe(terminalKey(1)));
    expect(target.creates()).toHaveLength(1);
    expectBound(target.creates()[0]!);
  });

  it("does not create on a replacement runtime when the previous workspace ensure resolves", async () => {
    const awaiting = Promise.withResolvers<Response>();
    const target = runtime({ holdEnsure: awaiting.promise });
    openRoot();
    fireEvent.click(screen.getByRole("button", { name: "New terminal", exact: true }));
    await waitFor(() => expect(target.writes).toHaveLength(1));
    expectBound(target.writes[0]!);
    act(() => useConnection.setState({ runtimeSlot: "different-slot" }));
    await act(async () => awaiting.resolve(Response.json({ workspace: { id: workspaceId, revision: 1 } })));
    await waitFor(() => expect(useShellSessions.getState().creating).toBe(false));
    expect(target.writes.map(({ path }) => path)).toEqual(["/api/terminal/workspaces/ensure"]);
    expect(useTabs.getState().tabs).toEqual([]);
    expect(invoke).not.toHaveBeenCalledWith("local-terminal:create", expect.anything());
  });

  it("a computer row's New folder opens the inline row under that row's computer", async () => {
    const target = runtime();
    openRoot();
    fireEvent.click((await openNewMenu("Main computer")).getByRole("menuitem", { name: "New folder", exact: true }));
    const form = within(screen.getByRole("group", { name: "New in Main computer" }));
    expect(form.getByText("~/projects/")).toBeVisible();
    const name = form.getByRole("textbox", { name: "Folder name" });
    expect(name).toHaveFocus();
    fireEvent.change(name, { target: { value: "release-test" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect(target.writes).toHaveLength(1));
    expect(target.writes[0]).toMatchObject({ path: "/api/projects/mkdir", body: { parent: "projects", name: "release-test" } });
    expectBound(target.writes[0]!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("New terminal falls back to the Terminals tab, with its error states, when no session can be created", async () => {
    const target = runtime({ fail: true });
    openRoot();
    fireEvent.click(screen.getByRole("button", { name: "New terminal", exact: true }));
    await waitFor(() => expect(activeTab()?.kind).toBe("terminals"));
    await waitFor(() => expect(target.creates()).toHaveLength(1));
    expectBound(target.creates()[0]!);
    expect(useShellSessions.getState().error).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^Terminal/, selected: true })).toBeVisible();
  });

  it("a This Mac terminal names This Mac in its tab and pane header", async () => {
    runtime({ listed: [wireTab(1, "Hosted shell")] });
    const localId = useTabs.getState().openTab({ kind: "terminal", title: "zsh", sessionName: "local:t9" });
    const hostedId = useTabs.getState().openTab({ kind: "terminal", title: "Hosted shell", sessionName: terminalKey(1) });
    openRoot();
    expect(await screen.findByText(terminalKey(1), { selector: "output" })).toHaveAttribute("data-focused", "true");
    fireEvent.click(screen.getByRole("tab", { name: /zsh|Local shell/ }));
    const pane = await screen.findByRole("region", { name: "Local shell" });
    expect(pane).toHaveTextContent("This computer");
    expect(within(pane).getByText("local:t9")).toHaveAttribute("data-focused", "true");
    expect(useTabs.getState().tabs.map(({ id }) => id)).toEqual([localId, hostedId]);
  });

  it("a terminal tab gets the Studio pane header with its directory and one close", async () => {
    runtime({ listed: [wireTab(1, "fix-ci")] });
    useTabs.getState().openTab({ kind: "terminal", title: "fix-ci", sessionName: terminalKey(1) });
    openRoot();
    const pane = await screen.findByRole("region", { name: "fix-ci" });
    expect(pane).toHaveTextContent("~/projects/matrix-os");
    expect(pane).toHaveTextContent("Main computer");
    const close = within(pane).getAllByRole("button", { name: /Close.*fix-ci/ });
    expect(close).toHaveLength(1);
    fireEvent.click(close[0]!);
    expect(useTabs.getState().tabs.filter(({ kind }) => kind === "terminal")).toEqual([]);
  });

  it("keeps the exact split sibling and its focus when Studio is left and reopened", async () => {
    const target = runtime({ listed: [wireTab(2, "Parent shell")] });
    const tabId = useTabs.getState().openTab({ kind: "terminal", title: "Parent shell", sessionName: terminalKey(2) });
    const root = openRoot();
    const pane = await screen.findByRole("region", { name: "Parent shell" });
    fireEvent.click(within(pane).getByRole("button", { name: "Split right pane Parent shell" }));
    const second = await screen.findByText(terminalKey(1), { selector: "output" });
    expect(second).toHaveAttribute("data-focused", "true");
    expect(target.creates()).toHaveLength(1);
    expectBound(target.creates()[0]!);
    root.unmount();
    openRoot();
    expect(await screen.findByText(terminalKey(1), { selector: "output" })).toHaveAttribute("data-focused", "true");
    expect(await screen.findByText(terminalKey(2))).toHaveAttribute("data-focused", "false");
    const sibling = screen.getByText(terminalKey(1), { selector: "output" }).closest("[data-pane]") as HTMLElement;
    fireEvent.click(within(sibling).getByRole("button", { name: /Close/ }));
    expect(await screen.findByText(terminalKey(2))).toHaveAttribute("data-focused", "true");
    expect(screen.queryByText(terminalKey(1))).not.toBeInTheDocument();
    expect(activeTab()?.id).toBe(tabId);
  });

  it("a local terminal identifies this computer in its pane header", async () => {
    runtime();
    useTabs.getState().openTab({ kind: "terminal", title: "Local shell", sessionName: "local:t9" });
    openRoot();
    const pane = await screen.findByRole("region", { name: "Local shell" });
    expect(pane).toHaveTextContent("This computer");
    expect(pane).not.toHaveTextContent("Main computer");
    expect(within(pane).getByText("local:t9")).toHaveAttribute("data-focused", "true");
  });

  it("keeps the surviving split instance when the original terminal finishes after its pane closes", async () => {
    const target = runtime({ listed: [wireTab(2, "Original shell")] });
    const tabId = useTabs.getState().openTab({ kind: "terminal", title: "Original shell", sessionName: terminalKey(2) });
    openRoot();
    const origin = await screen.findByRole("region", { name: "Original shell" });
    fireEvent.click(within(origin).getByRole("button", { name: "Split right pane Original shell" }));
    const sibling = await screen.findByText(terminalKey(1), { selector: "output" });
    fireEvent.click(within(origin).getByRole("button", { name: "Close pane Original shell" }));
    expect(sibling).toBeInTheDocument();
    target.finish(2);
    await act(async () => { await useShellSessions.getState().load(useConnection.getState().api!); });
    expect(useShellSessions.getState().sessions.find(({ name }) => name === terminalKey(2))?.status).toBe("exited");
    expect(screen.getByText(terminalKey(1), { selector: "output" })).toBe(sibling);
    expect(sibling).toHaveAttribute("data-focused", "true");
    expect(activeTab()?.id).toBe(tabId);
    expect(target.creates()).toHaveLength(1);
  });

  it("keeps a finished solo terminal visible with its output surface detached", async () => {
    const target = runtime({ listed: [wireTab(2, "Finished shell")] });
    useTabs.getState().openTab({ kind: "terminal", title: "Finished shell", sessionName: terminalKey(2) });
    openRoot();
    await screen.findByRole("region", { name: "Finished shell" });
    const terminal = await screen.findByText(terminalKey(2), { selector: "output" });
    expect(terminal).toHaveAttribute("data-active", "true");
    target.finish(2);
    await act(async () => { await useShellSessions.getState().load(useConnection.getState().api!); });
    expect(screen.getByText(terminalKey(2), { selector: "output" })).toBe(terminal);
    expect(terminal).toHaveAttribute("data-active", "false");
    expect(screen.getByText("Terminal finished", { selector: "[role=status]" })).toBeVisible();
  });
});
