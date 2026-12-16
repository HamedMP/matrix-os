// @vitest-environment jsdom
// Spec 2797 → D4 (T097): Web Desktop and Electron Desktop draw the same
// blackboard for the US1 journey. Each surface runs its real entry point
// (`BlackboardSurface`, `ElectronBlackboard`) over the same gateway; only the
// network, the shells' Settings and the Web socket credential are replaced.
// Faults caught: Electron offering the blackboard while the gateway's gate is
// closed, or keeping a saved blackboard after it closes; Electron's empty
// board, composer or system button drifting from Web's; a compose turn that
// never reaches the gateway or never draws the committed view on one surface;
// the system button losing Settings or the view switch on one surface; the
// Electron socket carrying a credential in its URL.
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OsViewMode } from "@matrix-os/contracts";
import { BlackboardSurface } from "../../shell/src/blackboard/BlackboardSurface";
import { closeBlackboard, useBlackboardAvailability, useWebViewModes } from "../../shell/src/blackboard/availability";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { ElectronBlackboard } from "../../desktop/src/renderer/src/blackboard/ElectronBlackboard";
import { blackboardGatewayUrl, blackboardSocketUrl, probeBlackboard } from "../../desktop/src/renderer/src/blackboard/gateway";
import { useNativeDesktopMode, useNativeViewModes } from "../../desktop/src/renderer/src/stores/native-desktop-mode";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";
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

  it("offers the same system menu, opens each surface's Settings and switches views", async () => {
    const menus: string[][] = [];
    for (const surface of surfaces) {
      router(null);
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
      unmount();
    }
    expect(menus[0]).toEqual(expect.arrayContaining(["Settings", "Desktop", "Canvas", "Blackboard"]));
    expect(menus[1]).toEqual(menus[0]);
  });
});
