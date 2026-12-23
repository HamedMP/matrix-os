// @vitest-environment jsdom
// Spec 2797 → D4 (T097) and D5 (T099): Web Desktop and Electron Desktop draw
// the same blackboard for the US1 journey (empty board to a drawn view) and
// the US2 journey (change a block, undo, recover). Each surface runs its real entry point
// (`BlackboardSurface`, `ElectronBlackboard`) over the same gateway; only the
// network, the shells' Settings and the Web socket credential are replaced.
// Faults caught: Electron offering the blackboard while the gateway's gate is
// closed, or keeping a saved blackboard after it closes; Electron's empty
// board, composer or system button drifting from Web's; a compose turn that
// never reaches the gateway or never draws the committed view on one surface;
// the system button losing Settings or the view switch on one surface; the
// Electron socket carrying a credential in its URL; "Change with Matrix",
// Undo, Versions or safe mode missing or behaving differently on one surface;
// Electron loading an owner-made block's code into a frame it cannot sandbox,
// or asking for its grants.
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OsViewMode } from "@matrix-os/contracts";
import type { OwnerBlockInfo } from "@matrix-os/contracts/blackboard";
import { BlackboardSurface } from "../../shell/src/blackboard/BlackboardSurface";
import { closeBlackboard, useBlackboardAvailability, useWebViewModes } from "../../shell/src/blackboard/availability";
import { useSafeMode } from "../../shell/src/blackboard/host/SafeMode";
import { useSelection } from "../../shell/src/blackboard/select/store";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { ElectronBlackboard } from "../../desktop/src/renderer/src/blackboard/ElectronBlackboard";
import { blackboardGatewayUrl, blackboardSocketUrl, probeBlackboard } from "../../desktop/src/renderer/src/blackboard/gateway";
import { useNativeDesktopMode, useNativeViewModes } from "../../desktop/src/renderer/src/stores/native-desktop-mode";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";
import { radialClockManifest } from "./fixtures/owner-block";
import { FakeSocket, respond, sampleView, TURN_ID, VIEW_ID } from "./shell/realtime-fakes";

vi.mock("../../shell/src/components/Settings", () => ({
  Settings: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-label="Settings">Web settings</div> : null),
}));
vi.mock("../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));
vi.mock("../../desktop/src/renderer/src/features/settings/SettingsView", () => ({
  default: () => <p>Electron settings</p>,
}));

interface Surface {
  name: string;
  /** Opens or closes the gateway's gate the way the surface learns it. */
  gate(open: boolean): void;
  mode(): OsViewMode;
  setMode(mode: OsViewMode): void;
  useModes(): readonly OsViewMode[];
  board(): ReactNode;
}

/** Electron Desktop's gateway client; the board's own requests go through `fetch` like Web's. */
const electronApi = { baseUrl: "http://gateway", get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } as unknown as ApiClient;

const surfaces: Surface[] = [
  {
    name: "Web Desktop",
    gate: (open) => (open ? useBlackboardAvailability.setState({ available: true }) : closeBlackboard()),
    mode: () => useDesktopMode.getState().mode,
    setMode: (mode) => useDesktopMode.getState().setMode(mode),
    useModes: useWebViewModes,
    board: () => <BlackboardSurface gatewayUrl="http://gateway" />,
  },
  {
    name: "Electron Desktop",
    gate: (open) => useNativeDesktopMode.getState().settleBlackboard(open),
    mode: () => useNativeDesktopMode.getState().mode,
    setMode: (mode) => useNativeDesktopMode.getState().setMode(mode),
    useModes: useNativeViewModes,
    board: () => <ElectronBlackboard api={electronApi} runtimeSlot="primary" sessionKey="owner|primary" />,
  },
];

function router(home: string | null) {
  const routes = new Map<string, (init?: RequestInit) => Response>();
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handler = routes.get(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    return handler ? handler(init) : respond({ error: "Not found" }, 404);
  });
  routes.set("GET /api/blackboard/space", () => respond({ revision: 1, space: { home, views: home ? [home] : [], theme: { preset: "night" }, composer: { rest: "center", voice: "tap", model: "auto" } } }));
  routes.set("GET /api/blackboard/owner-blocks", () => respond({ blocks: [] }));
  routes.set("POST /api/blackboard/compose", () => respond({ turnId: TURN_ID }, 202));
  vi.stubGlobal("fetch", fetchMock);
  return { routes, fetchMock };
}

function show(surface: Surface) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{surface.board()}</QueryClientProvider>);
}

/** The host layer as the owner meets it: every control, by role and name, in order. */
function hostControls(container: HTMLElement): string[] {
  const host = container.querySelector("[data-blackboard-host]");
  if (!host) throw new Error("No host layer");
  return Array.from(host.querySelectorAll("button, textarea, input, [role='list']"), (element) =>
    `${element.getAttribute("role") ?? element.tagName.toLowerCase()}:${element.getAttribute("aria-label") ?? element.textContent?.trim() ?? ""}`);
}

async function openSystemMenu() {
  fireEvent.pointerDown(screen.getByRole("button", { name: "System" }), { button: 0, ctrlKey: false });
  return screen.findByRole("menu");
}

beforeEach(() => {
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
  window.operator = { invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(() => () => undefined) } as unknown as typeof window.operator;
  useNativeDesktopMode.setState(useNativeDesktopMode.getInitialState(), true);
  useBlackboardAvailability.setState({ available: null });
  useDesktopMode.setState({ mode: "desktop", previousMode: null, _hydrated: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(surfaces)("$name: the blackboard is offered only while the gateway's gate is open", (surface) => {
  it("lists and selects the blackboard only with the gate open, and returns to Desktop when it closes", () => {
    surface.gate(false);
    const { result } = renderHook(() => surface.useModes());
    expect(result.current).toEqual(["desktop", "canvas"]);
    surface.setMode("blackboard");
    expect(surface.mode()).toBe("desktop");

    act(() => surface.gate(true));
    expect(result.current).toEqual(["desktop", "canvas", "blackboard"]);
    act(() => surface.setMode("blackboard"));
    expect(surface.mode()).toBe("blackboard");

    act(() => surface.gate(false));
    expect(surface.mode()).toBe("desktop");
  });
});

describe("Electron Desktop asks the gateway and keeps a saved blackboard only through the gate", () => {
  const api = (get: () => Promise<unknown>) => ({ get: vi.fn(get) }) as unknown as ApiClient;

  it("reads the gate from the blackboard space route, and any failure as closed", async () => {
    const open = api(async () => ({ space: {} }));
    expect(await probeBlackboard(open)).toBe(true);
    expect(open.get).toHaveBeenCalledWith("/api/blackboard/space", expect.objectContaining({ cache: "no-store", omitErrorBody: true }));
    expect(await probeBlackboard(api(async () => { throw new Error("404"); }))).toBe(false);
  });

  it("waits for the gate before drawing a saved blackboard, and draws Desktop once it is closed", async () => {
    window.operator.invoke = vi.fn(async (channel: string) => (channel === "state:get" ? { value: { mode: "blackboard" } } : { ok: true })) as typeof window.operator.invoke;
    await useNativeDesktopMode.getState().load();
    expect(useNativeDesktopMode.getState().mode).toBe("blackboard");
    act(() => useNativeDesktopMode.getState().settleBlackboard(false));
    expect(useNativeDesktopMode.getState().mode).toBe("desktop");
    await vi.waitFor(() => expect(window.operator.invoke).toHaveBeenCalledWith("state:set", { key: "desktopShell", value: { mode: "desktop" } }));
  });

  it("reaches another computer with the runtime selector, and authenticates its socket without a URL credential", () => {
    expect(blackboardGatewayUrl("https://app.matrix-os.com/", "primary")).toBe("https://app.matrix-os.com");
    const gateway = blackboardGatewayUrl("https://app.matrix-os.com", "pr-12");
    expect(gateway).toBe("https://app.matrix-os.com?runtime=pr-12");
    expect(blackboardSocketUrl(gateway)).toBe("wss://app.matrix-os.com/ws/blackboard?runtime=pr-12");
  });
});

describe("Web Desktop and Electron Desktop draw the same board for the US1 journey", () => {
  beforeEach(() => {
    for (const surface of surfaces) {
      surface.gate(true);
      surface.setMode("blackboard");
    }
  });

  it("starts a new owner on the same empty board, composer and system button", async () => {
    const drawn: string[][] = [];
    for (const surface of surfaces) {
      router(null);
      const { container, unmount } = show(surface);
      expect(await screen.findByRole("list", { name: "Suggestions" }), surface.name).toBeTruthy();
      drawn.push(hostControls(container));
      unmount();
    }
    expect(drawn[0]).toContain("button:System");
    expect(drawn[1]).toEqual(drawn[0]);
  });

  it.each(surfaces)("$name: a compose turn reaches the gateway and draws the committed view", async (surface) => {
    const net = router(null);
    show(surface);
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    act(() => FakeSocket.latest().accept());
    fireEvent.change(input, { target: { value: "show my apps" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(net.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/blackboard/compose"))).toBe(true));
    const call = net.fetchMock.mock.calls.find(([url]) => String(url).endsWith("/api/blackboard/compose"));
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({ text: "show my apps", model: "auto", context: {} });

    net.routes.set("GET /api/blackboard/space", () => respond({ revision: 2, space: { home: VIEW_ID, views: [VIEW_ID], theme: { preset: "night" }, composer: { rest: "center", voice: "tap", model: "auto" } } }));
    net.routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view: sampleView(), revision: 1 }));
    net.routes.set(`POST /api/blackboard/views/${VIEW_ID}/data`, () => respond({}));
    const socket = FakeSocket.latest();
    act(() => socket.emit({ type: "compose.op", turnId: TURN_ID, viewId: VIEW_ID, ops: [{ op: "add", path: "/root/children/0", value: { id: "n_note", type: "text", props: { text: "Drafted" } } }] }));
    expect(await screen.findByText("Drafted")).toBeTruthy();
    act(() => socket.emit({ type: "compose.done", turnId: TURN_ID, viewId: VIEW_ID, revision: 1, summary: "Made your apps view" }));
    expect(await screen.findByText("Made your apps view")).toBeTruthy();
    expect(await screen.findByText("Second")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Suggestions" })).toBeNull();
  });

  it("opens the Web socket with its query token and the Electron socket with none", async () => {
    const urls: string[] = [];
    for (const surface of surfaces) {
      router(null);
      const { unmount } = show(surface);
      await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(urls.length));
      urls.push(FakeSocket.latest().url);
      unmount();
    }
    expect(urls).toEqual(["ws://gateway/ws/blackboard?token=t", "ws://gateway/ws/blackboard"]);
  });

  it("offers the same system menu, opens each surface's classic Settings and switches views", async () => {
    const menus: string[][] = [];
    for (const surface of surfaces) {
      const { fetchMock } = router(null);
      const { unmount } = show(surface);
      await screen.findByRole("list", { name: "Suggestions" });
      let menu = await openSystemMenu();
      menus.push(Array.from(menu.querySelectorAll("[role='menuitem'], [role='menuitemradio']"), (item) => item.textContent?.replace(/\s+/g, " ").trim() ?? ""));
      expect(within(menu).getByRole("menuitemradio", { name: "Blackboard" }).getAttribute("aria-checked")).toBe("true");
      fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Canvas" }));
      expect(surface.mode(), surface.name).toBe("canvas");
      menu = await openSystemMenu();
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Settings" }));
      expect(await screen.findByRole("dialog", { name: "Settings" }), surface.name).toBeTruthy();
      // The classic Settings window only: no Blackboard Settings view is made or opened.
      expect(fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/builtins/")), surface.name).toEqual([]);
      unmount();
    }
    expect(menus[0]).toEqual(expect.arrayContaining(["Settings", "Desktop", "Canvas", "Blackboard"]));
    expect(menus[1]).toEqual(menus[0]);
  });
});

const BLOCK: OwnerBlockInfo = { type: "owner.radial-clock", appSlug: "block-radial-clock", revision: 1, manifest: radialClockManifest(), origin: "owner", grants: [] };
const VERSIONS = [
  { revision: 3, summary: "Renamed the title", author: "kernel", at: "2026-12-16T10:00:00.000Z" },
  { revision: 2, summary: "Added a figure", author: "owner", at: "2026-12-16T09:00:00.000Z" },
];

/** The owner's home view, saved at `state.revision` with `state.title`, optionally with an owner-made block. */
function homeRouter(state: { title: string; revision: number; clock?: boolean }) {
  const net = router(VIEW_ID);
  net.routes.set("GET /api/blackboard/space", () => respond({ revision: 7, space: { home: VIEW_ID, views: [VIEW_ID], theme: { preset: "paper" }, composer: { rest: "bottom", voice: "tap", model: "auto" } } }));
  net.routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => {
    const view = sampleView();
    view.root.children[0]!.props = { text: state.title, variant: "title" };
    if (state.clock) view.root.children.push({ id: "n_clock", type: BLOCK.type, props: {} } as never);
    return respond({ view, revision: state.revision });
  });
  net.routes.set(`POST /api/blackboard/views/${VIEW_ID}/data`, () => respond({}));
  net.routes.set(`GET /api/blackboard/views/${VIEW_ID}/versions`, () => respond(VERSIONS));
  net.routes.set("GET /api/blackboard/owner-blocks", () => respond({ blocks: [BLOCK] }));
  net.routes.set(`POST /api/apps/${BLOCK.appSlug}/session`, () => respond({ expiresAt: Date.now() + 60_000 }));
  net.routes.set(`GET /apps/${BLOCK.appSlug}/`, () => new Response("<!doctype html><div id=root></div>", { headers: { "content-type": "text/html" } }));
  net.routes.set(`POST /api/blackboard/owner-blocks/${BLOCK.appSlug}/drawn`, () => respond({ ok: true }));
  const calls = (method: string, path: string) =>
    net.fetchMock.mock.calls.filter(([url, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === method && new URL(String(url)).pathname === path);
  const body = (method: string, path: string) => JSON.parse(String((calls(method, path).at(-1)?.[1] as RequestInit).body)) as Record<string, unknown>;
  return { ...net, calls, body };
}

async function showHome(surface: Surface, title: string) {
  const utils = show(surface);
  await screen.findByText(title);
  await waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0));
  act(() => FakeSocket.latest().accept());
  return utils;
}

async function send(words: string) {
  fireEvent.change(screen.getByRole("textbox", { name: /tell matrix/i }), { target: { value: words } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

describe.each(surfaces)("$name: the US2 journey on the shared board", (surface) => {
  beforeEach(() => {
    useSafeMode.setState({ active: false });
    useSelection.getState().clear();
    surface.gate(true);
    surface.setMode("blackboard");
  });

  it("changes a picked block with Matrix: the request names that block", async () => {
    const net = homeRouter({ title: "Today", revision: 3 });
    const { container } = await showHome(surface, "Today");
    fireEvent.contextMenu(container.querySelector("[data-node-id='n_first']")!, { clientX: 120, clientY: 80 });
    fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Change with Matrix" }));
    expect(await screen.findByRole("button", { name: "Stop acting on First" })).toBeTruthy();
    await send("make it bigger");
    await waitFor(() => expect(net.calls("POST", "/api/blackboard/compose")).toHaveLength(1));
    expect(net.body("POST", "/api/blackboard/compose").context).toEqual({ viewId: VIEW_ID, nodeIds: ["n_first"] });
  });

  it("undoes a saved turn by restoring the revision before it", async () => {
    const state = { title: "Today", revision: 3 };
    const net = homeRouter(state);
    net.routes.set(`POST /api/blackboard/views/${VIEW_ID}/restore`, () => {
      Object.assign(state, { title: "Today", revision: 5 });
      return respond({ revision: 5 });
    });
    await showHome(surface, "Today");
    await send("call it Tomorrow");
    await waitFor(() => expect(net.calls("POST", "/api/blackboard/compose")).toHaveLength(1));
    Object.assign(state, { title: "Tomorrow", revision: 4 });
    act(() => FakeSocket.latest().emit({ type: "compose.done", turnId: TURN_ID, viewId: VIEW_ID, revision: 4, summary: "Renamed the title" }));
    await screen.findByText("Tomorrow");
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await screen.findByText("Today");
    expect(net.body("POST", `/api/blackboard/views/${VIEW_ID}/restore`)).toMatchObject({ revision: 3 });
  });

  it("restores an earlier revision from Versions in the system button", async () => {
    const state = { title: "Today", revision: 3 };
    const net = homeRouter(state);
    net.routes.set(`POST /api/blackboard/views/${VIEW_ID}/restore`, () => {
      Object.assign(state, { title: "First draft", revision: 4 });
      return respond({ revision: 4 });
    });
    await showHome(surface, "Today");
    fireEvent.pointerDown(screen.getByRole("button", { name: "System" }), { button: 0, ctrlKey: false });
    fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Versions" }));
    const panel = await screen.findByRole("dialog", { name: "Versions" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Restore: Added a figure" }));
    await screen.findByText("First draft");
    expect(net.body("POST", `/api/blackboard/views/${VIEW_ID}/restore`)).toMatchObject({ revision: 2 });
  });

  it("enters safe mode from the fixed shortcut: default theme, no owner-made blocks, and leaves on request", async () => {
    homeRouter({ title: "Today", revision: 3, clock: true });
    const { container } = await showHome(surface, "Today");
    const theme = () => container.querySelector("[data-blackboard-theme]")!.getAttribute("data-blackboard-theme");
    await waitFor(() => expect(container.querySelector("[data-node-id='n_clock']")).not.toBeNull());
    expect(theme()).toBe("paper");
    fireEvent.keyDown(screen.getByRole("textbox", { name: /tell matrix/i }), { code: "KeyS", key: "s", ctrlKey: true, altKey: true });
    expect(theme()).toBe("night");
    expect(container.querySelector("[data-node-id='n_clock']")).toBeNull();
    expect(screen.getByText("First")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Leave safe mode" }));
    expect(theme()).toBe("paper");
  });
});

describe("owner-made blocks on each surface", () => {
  beforeEach(() => {
    useSafeMode.setState({ active: false });
    for (const surface of surfaces) {
      surface.gate(true);
      surface.setMode("blackboard");
    }
  });

  it("Web Desktop runs the block in its null-origin sandboxed frame", async () => {
    homeRouter({ title: "Today", revision: 3, clock: true });
    await showHome(surfaces[0]!, "Today");
    const frame = await screen.findByTitle("Meeting clock");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  });

  it("Electron Desktop keeps the block's place and says where it runs, without loading it or asking for its grants", async () => {
    const net = homeRouter({ title: "Today", revision: 3, clock: true });
    const { container } = await showHome(surfaces[1]!, "Today");
    expect(await screen.findByText("Runs in Matrix on the web for now.")).toBeTruthy();
    const block = container.querySelector("[data-node-id='n_clock'] [data-owner-block]")!;
    expect(block.getAttribute("data-owner-block")).toBe(BLOCK.type);
    expect(within(block as HTMLElement).getByText("Meeting clock")).toBeTruthy();
    expect(container.querySelector("iframe")).toBeNull();
    expect(net.calls("GET", `/apps/${BLOCK.appSlug}/`)).toHaveLength(0);
    expect(net.calls("POST", `/api/apps/${BLOCK.appSlug}/session`)).toHaveLength(0);
    expect(net.fetchMock.mock.calls.some(([url]) => /\/owner-blocks\/[^/]+\/(grants|drawn)$/.test(new URL(String(url)).pathname))).toBe(false);
  });
});
