// @vitest-environment jsdom
import React from "react";
import { webcrypto } from "node:crypto";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerStudioBuiltins, registerStudioSpacePage } from "@matrix-os/ui/studio";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "@desktop/shared/request-session";
import CommandPalette from "@desktop/renderer/src/features/palette/CommandPalette";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import type { Terminal as XTerminal } from "@xterm/xterm";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { syncShellSessions } from "@desktop/renderer/src/lib/shell-session-sync";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useUi } from "@desktop/renderer/src/stores/ui";
import { useTabs } from "@desktop/renderer/src/stores/tabs";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(), onEvent: vi.fn(() => () => undefined) }));

const { terminals } = vi.hoisted(() => ({ terminals: [] as XTerminal[] }));
vi.mock("@xterm/xterm", async (importActual) => {
  const actual = await importActual<typeof import("@xterm/xterm")>();
  return {
    ...actual,
    Terminal: class RecordedTerminal extends actual.Terminal {
      constructor(options?: ConstructorParameters<typeof actual.Terminal>[0]) {
        super(options);
        terminals.push(this);
      }
    },
  };
});
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { dispose() {} } }));

function terminalText(terminal: XTerminal): string {
  const buffer = terminal.buffer.active;
  return Array.from({ length: buffer.length }, (_, row) => buffer.getLine(row)?.translateToString(true) ?? "").join("\n");
}

class FixtureSocket {
  readonly url: URL;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = new URL(url);
    sockets.push(this);
  }

  send() {}
  close() { this.closed = true; }
  frame(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

const sockets: FixtureSocket[] = [];

const origin = "https://studio-final.fixture.invalid";
const slot = "owned-7";
const computerId = `computer:${slot}`;
const generation = 7;
const sessionKey = desktopRequestSessionKey({ runtimeSlot: slot, authGeneration: generation });
const workspaceId = `tws_${"1".repeat(32)}`;
const terminal = { workspaceId, tabId: `tt_${"2".repeat(32)}`, incarnation: `ti_${"3".repeat(32)}` };
const hiddenTerminal = { ...terminal, tabId: `tt_${"4".repeat(32)}` };

let previousConnection: ReturnType<typeof useConnection.getState>;
let previousSessions: ReturnType<typeof useShellSessions.getState>;
let unbind: () => void;
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");

beforeEach(() => {
  sockets.length = 0;
  terminals.length = 0;
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  vi.stubGlobal("WebSocket", FixtureSocket);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  previousConnection = useConnection.getState();
  previousSessions = useShellSessions.getState();
  useShellSessions.setState({ sessions: [], loading: false, creating: false, error: null, catalogAuthority: undefined });
  useTabs.setState({ tabs: [], activeTabId: null });
  useUi.getState().setPaletteOpen(false);
  useDesktopStudioGate.setState({ shell: true });
  vi.mocked(invoke).mockImplementation(async (channel) => {
    if (channel === "local-terminal:watch") return { status: "ready", terminals: [] } as never;
    return { value: null } as never;
  });
  registerStudioBuiltins();
  const unregisterSpace = registerStudioSpacePage();
  const unbindHost = bindDesktopStudioHost();
  unbind = () => { unbindHost(); unregisterSpace(); };
});

afterEach(() => {
  cleanup();
  unbind();
  useDesktopStudioGate.setState({ shell: null });
  useConnection.setState(previousConnection);
  useShellSessions.setState(previousSessions);
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

interface Request {
  method: string;
  url: URL;
  body: unknown;
  session: string | null;
}

function connect(resolve: (request: Request) => Response | undefined | Promise<Response | undefined>) {
  const requests: Request[] = [];
  const api = createApiClient({ baseUrl: origin, getRuntimeSlot: () => useConnection.getState().runtimeSlot,
    async fetchFn(url, init) {
      const request = { method: init?.method ?? "GET", url: new URL(url),
        body: typeof init?.body === "string" ? JSON.parse(init.body) as unknown : undefined,
        session: new Headers(init?.headers).get(DESKTOP_REQUEST_SESSION_HEADER) };
      requests.push(request);
      const resolved = await resolve(request);
      if (resolved) return resolved;
      if (request.url.pathname === "/api/system/info") return Response.json({ runtime: { machineId: "fixture-machine", runtimeSlot: slot } });
      if (request.url.pathname === "/api/terminal/workspaces") return Response.json({ workspaces: [] });
      if (request.url.pathname === "/api/workspace/projects") return Response.json({ projects: [] });
      return Response.json({ error: "Not found" }, { status: 404 });
    },
  });
  useConnection.setState({ status: "signed-in", userId: "user_main_fixture", handle: "fixture", platformHost: origin,
    authGeneration: generation, runtimeSlot: slot, api });
  return requests;
}

const activeTab = () => useTabs.getState().tabs.find(({ id }) => id === useTabs.getState().activeTabId);

function terminalRow({ tabId, incarnation }: typeof terminal, name: string) {
  return { id: tabId, incarnation, name, cwd: "projects/current", status: "running", revision: 1,
    agent: { providerId: "codex" } };
}

it.each(["sidebar", "page"] as const)("preserves exact owner membership through a %s terminal open", async (surface) => {
  const {
    createStudioSpacesFixtureApp, seedStudioSpace, seedStudioSpaceMembership, studioSpacesFixtureToken,
    STUDIO_SPACES_FIXTURE_ORIGIN,
  } = await import("../platform/studio-spaces-fixture.js");
  const { createTestPlatformDb, destroyTestPlatformDb } = await import("../platform/platform-db-test-helper.js");
  const { JWT_SECRET } = await import("../platform/proxy-routing-test-utils.js");
  const id = "fe34e9de-c642-4d97-a30b-12075d85f104";
  const name = "V1 owner release Space";
  const member = { kind: "terminal", computer: { kind: "runtime", runtimeSlot: slot }, ...terminal };
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
  const { db } = await createTestPlatformDb({ freshSchema: true, serializeTransactions: true });
  const pendingPlatform = new Set<Promise<Response>>();
  let servingFixture = true;
  let pendingMembers = Promise.withResolvers<void>();
  const pendingCatalog = Promise.withResolvers<void>();
  try {
    const app = createStudioSpacesFixtureApp(db);
    const token = await studioSpacesFixtureToken("user_main_fixture", slot);
    await seedStudioSpace(db, "user_main_fixture", id, name);
    await seedStudioSpaceMembership(db, "user_main_fixture", id, member, true);
    await seedStudioSpaceMembership(db, "user_main_fixture", id,
      { ...member, tabId: hiddenTerminal.tabId, incarnation: `ti_${"5".repeat(32)}` }, true);
    await seedStudioSpace(db, "user_other_fixture", "c0201ba3-7ac7-498f-b116-fcb378dd1e6e", "Other owner's Space");
    let replacement = false;
    let memberReadHeld = true;
    let catalogReadHeld = false;
    const currentBirth = `ti_${"6".repeat(32)}`;
    const requests = connect(async ({ url, body, session, method }) => {
      if (url.pathname === "/api/v1/studio.spaces.members" && memberReadHeld) await pendingMembers.promise;
      if (url.pathname.startsWith("/api/v1/studio.spaces.")) {
        if (!servingFixture) return new Response(null, { status: 503 });
        if (session !== sessionKey) return Response.json({ error: "Session changed" }, { status: 401 });
        const response = app.request(STUDIO_SPACES_FIXTURE_ORIGIN + url.pathname + url.search, { method, body: JSON.stringify(body),
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json", host: "app.matrix-os.com" } });
        const pending = Promise.resolve(response);
        pendingPlatform.add(pending);
        try { return await pending; }
        finally { pendingPlatform.delete(pending); }
      }
      if (url.pathname === "/api/terminal/workspaces") {
        const listed = replacement ? { ...terminal, incarnation: currentBirth } : terminal;
        if (catalogReadHeld) await pendingCatalog.promise;
        return Response.json({ workspaces: [{ id: workspaceId, revision: 1,
          tabs: [terminalRow(listed, "Exact Space member"), terminalRow(hiddenTerminal, "Other terminal")] }] });
      }
      return undefined;
    });
    render(<><DesktopStudioRoot onViewChange={vi.fn()} /><CommandPalette /></>);

    const row = await screen.findByRole("button", { name, exact: true });
    expect(screen.queryByRole("button", { name: "Other owner's Space", exact: true })).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-pressed", "true");
    expect(useTabs.getState().tabs).toHaveLength(0);
    await waitFor(() => expect(requests.find(({ url }) => url.pathname === "/api/v1/studio.spaces.list")).toMatchObject({ session: sessionKey, body: {} }));
    await waitFor(() => expect(requests.filter(({ url }) => url.pathname === "/api/v1/studio.spaces.members")).toContainEqual(
      expect.objectContaining({ session: sessionKey, body: { items: expect.arrayContaining([member]) } })));
    const pin = screen.getByRole("button", { name: `Pin ${name}`, exact: true });
    pin.focus();
    expect(pin).toHaveFocus();
    fireEvent.click(pin);
    await waitFor(() => expect(requests.filter(({ url }) => url.pathname === "/api/v1/studio.spaces.update")).toEqual([
      expect.objectContaining({ session: sessionKey, body: { id, baseRevision: 1, pinned: true } }),
    ]));
    expect(requests.some(({ url }) => url.pathname === "/api/v1/studio.ui.patch")).toBe(false);
    const pinned = within(await screen.findByRole("region", { name: "Pinned" }));
    expect(pinned.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pinned.getByRole("button", { name: `Open ${name} in tab`, exact: true }));
    const pageTitle = await screen.findByRole("heading", { name, level: 1 });
    expect(pageTitle).toBeVisible();
    expect(activeTab()?.studioRef).toMatchObject({ path: "__space__", params: { space: "user-fe34e9de-c642-4d97-a30b-12075d85f104-3824e459520442bd" } });
    expect(within(pageTitle.closest("section")!).getByText("Loading space items")).toBeVisible();
    expect(screen.queryByText("Nothing live in this space.")).toBeNull();
    memberReadHeld = false;
    pendingMembers.resolve();
    expect(await screen.findByRole("treeitem", { name: /^Exact Space member/ })).toBeVisible();
    expect(screen.queryByRole("treeitem", { name: /^Other terminal/ })).toBeNull();
    const persisted = await app.request(`${STUDIO_SPACES_FIXTURE_ORIGIN}/api/v1/studio.spaces.list`, {
      method: "POST", body: "{}", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", host: "app.matrix-os.com" },
    });
    await expect(persisted.json()).resolves.toMatchObject({ ok: true, result: { spaces: [{ id, revision: 2, pinned: true }] } });

    const pageButton = () => screen.getByRole("button", { name: "Open Exact Space member · codex" });
    const spaceRow = () => screen.getByRole("treeitem", { name: /^Exact Space member/ });
    const memberButton = surface === "page" ? pageButton : spaceRow;
    const ref = { workspaceId: terminal.workspaceId, tabId: terminal.tabId };
    const ws = () => sockets.filter(({ url }) => url.pathname === "/ws/terminal/tab");
    const attach = (socket: FixtureSocket, incarnation: string, text: string) => {
      act(() => {
        socket.frame({ type: "attached", terminalRef: ref, incarnation, revision: 1, nextSeq: 0,
          canonicalSize: { cols: 120, rows: 36 }, ownership: "writer" });
        socket.frame({ type: "output", terminalRef: ref, revision: 1, seq: 1, data: text });
      });
    };
    const spaceTabId = activeTab()!.id;
    act(() => {
      useTabs.getState().openTabInstance({ kind: "app", title: "Background notes" });
      useTabs.getState().openTabInstance({ kind: "app", title: "Background files" });
      useTabs.getState().focusTab(spaceTabId);
    });
    fireEvent.click(memberButton());
    await waitFor(() => expect(ws()).toHaveLength(1));
    expect(ws()[0]!.url.searchParams.get("expectedIncarnation")).toBe(terminal.incarnation);
    attach(ws()[0]!, terminal.incarnation, "original birth output");
    const activeXterm = terminals.at(-1)!;
    await waitFor(() => expect(terminalText(activeXterm)).toContain("original birth output"));
    const first = activeTab()!;
    const background = screen.getByRole("tab", { name: /^Background notes/ });
    const exactTab = screen.getByRole("tab", { name: /^Exact Space member/ });
    fireEvent.dragStart(background, { dataTransfer: {} });
    fireEvent.drop(exactTab, { dataTransfer: {} });
    expect(useTabs.getState().tabs.at(-1)?.title).toBe("Background notes");
    expect(activeTab()?.id).toBe(first.id);
    expect(terminals).toEqual([activeXterm]);
    expect(ws()).toHaveLength(1);
    expect(ws()[0]!.closed).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Close Background files" }));
    expect(screen.queryByRole("tab", { name: /^Background files/ })).toBeNull();
    expect(activeTab()?.id).toBe(first.id);
    expect(terminals).toEqual([activeXterm]);
    expect(ws()).toHaveLength(1);
    expect(ws()[0]!.closed).toBe(false);
    await act(async () => { await syncShellSessions(useConnection.getState().api!); });
    expect(terminals).toEqual([activeXterm]);
    expect(ws()).toHaveLength(1);
    expect(ws()[0]!.closed).toBe(false);
    const revision = useShellSessions.getState().authoritativeRevision;
    fireEvent.click(screen.getByRole("button", { name: "Open command palette" }));
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await waitFor(() => expect(useShellSessions.getState().authoritativeRevision).toBeGreaterThan(revision));
    expect(terminals).toEqual([activeXterm]);
    expect(activeXterm.element?.isConnected).toBe(true);
    expect(requests.filter(({ url }) => url.pathname === "/api/terminal/workspaces").at(-1)).toMatchObject({ session: sessionKey });
    expect(ws()).toHaveLength(1);
    expect(ws()[0]!.closed).toBe(false);
    expect(screen.queryByText("Terminal unavailable on this computer")).toBeNull();
    fireEvent.click(within(palette).getByRole("button", { name: "Close command palette" }));
    act(() => { useTabs.getState().closeTab(first.id); });
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(`^${name}`) }));
    expect(pageButton()).toBeVisible();

    // Refresh with unchanged item identities. Hold the new membership reply while updating row objects.
    const stableRead = requests.filter(({ url }) => url.pathname === "/api/v1/studio.spaces.members").length;
    memberReadHeld = true;
    pendingMembers = Promise.withResolvers<void>();
    fireEvent.focus(window);
    await waitFor(() => expect(requests.filter(({ url }) => url.pathname === "/api/v1/studio.spaces.members").length).toBeGreaterThan(stableRead));
    expect(spaceRow()).toBeVisible();
    expect(pageButton()).toBeVisible();

    // The remote pane is now replaced. The renderer still has the old list while the fetch is held.
    replacement = true;
    catalogReadHeld = true;
    const before = requests.filter(({ url }) => url.pathname === "/api/terminal/workspaces").length;
    fireEvent.focus(window);
    await waitFor(() => expect(requests.filter(({ url }) => url.pathname === "/api/terminal/workspaces").length).toBeGreaterThan(before));
    fireEvent.click(memberButton());
    const next = await waitFor(() => {
      const current = ws().filter(({ closed }) => !closed).at(-1);
      expect(current).toBeDefined();
      return current!;
    });
    expect(next.url.searchParams.get("expectedIncarnation")).toBe(terminal.incarnation);
    attach(next, currentBirth, "replacement birth output");
    expect(next.closed).toBe(true);
    await act(async () => { await Promise.resolve(); });
    expect(terminals.some((xterm) => terminalText(xterm).includes("replacement birth output"))).toBe(false);

    memberReadHeld = false;
    pendingMembers.resolve();
    pendingCatalog.resolve();
    await waitFor(() => expect(screen.queryByRole("treeitem", { name: /^Exact Space member/ })).toBeNull());
    expect(screen.getByText("Terminal unavailable on this computer")).toBeVisible();

    if (surface === "page") {
      // The new birth can be opened only after the owner adds it as its own member.
      await seedStudioSpaceMembership(db, "user_main_fixture", id, { ...member, incarnation: currentBirth }, true);
      catalogReadHeld = false;
      fireEvent.focus(window);
      fireEvent.click(await screen.findByRole("treeitem", { name: /^Exact Space member/ }));
      const fresh = await waitFor(() => {
        const socket = ws().find(({ url, closed }) => !closed && url.searchParams.get("expectedIncarnation") === currentBirth);
        expect(socket).toBeDefined();
        return socket!;
      });
      attach(fresh, currentBirth, "verified new birth");
      await waitFor(() => expect(terminalText(terminals.at(-1)!)).toContain("verified new birth"));
      const socketCount = ws().length;
      act(() => { useConnection.setState({ userId: "user_other_fixture", runtimeSlot: "owned-8", authGeneration: generation + 1 }); });
      await waitFor(() => expect(fresh.closed).toBe(true));
      expect(ws()).toHaveLength(socketCount);
    }
  } finally {
    servingFixture = false;
    cleanup();
    pendingMembers.resolve();
    pendingCatalog.resolve();
    await Promise.allSettled([...pendingPlatform]);
    await destroyTestPlatformDb(db);
    vi.unstubAllEnvs();
  }
}, 20_000);
