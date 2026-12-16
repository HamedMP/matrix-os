// @vitest-environment jsdom
// Spec 2797 → C1: the blackboard as a third Web OS view beside Desktop and
// Canvas. Faults caught: the mode appearing (or being selectable) while the
// gateway gate is closed; a saved blackboard preference stranding the owner
// when the gate closes; existing owners losing their saved Desktop or Canvas
// mode; switching views dropping open apps or the Chat; Desktop chrome
// flashing before the saved presentation resolves; no launcher entry or way
// back; Electron Desktop storing a mode it cannot show.
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isOsViewDestinationPath, normalizeOsViewMode, OS_VIEW_DESTINATION_PATHS } from "@matrix-os/contracts";
import { createBlackboardRoutes } from "../../../packages/gateway/src/blackboard/routes.js";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { useWindowManager } from "../../../shell/src/hooks/useWindowManager";
import { probeBlackboardAvailability, useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { WebOsViewSwitch } from "../../../shell/src/blackboard/WebOsViewSwitch";
import { buildWebDesktopLauncherApps, resolveWebDesktopBuiltInLaunch } from "../../../shell/src/lib/web-desktop-app-launch";
import { CanvasToolbar } from "../../../shell/src/components/canvas/CanvasToolbar";

vi.mock("../../../shell/src/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/UserButton", () => ({ UserButton: () => <button type="button">Account</button> }));
vi.mock("../../../shell/src/components/onboarding/GettingStartedPopover", () => ({
  GettingStartedPopover: () => <button type="button">Getting started</button>,
}));
vi.mock("../../../shell/src/blackboard/BlackboardSurface", () => ({
  BlackboardSurface: () => <main aria-label="Blackboard" />,
}));

const SPACE = { revision: 1, space: { home: null, views: [], theme: { preset: "night" }, composer: { rest: "center", voice: "tap", model: "auto" } } };

function respond(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** The shell's probe answered by the real gateway routes with the gate closed. */
function gatewayWithGate(enabled: boolean) {
  const routes = createBlackboardRoutes({
    service: { getSpace: async () => SPACE } as never,
    gate: { isEnabled: async () => enabled },
    getUserId: () => "user_a",
  });
  return vi.fn(async (url: string, init?: RequestInit) => routes.request(String(url).replace(/^.*\/api\/blackboard/, ""), init));
}

const modes = () => useDesktopMode.getState().visibleModes().map((mode) => mode.id);
const launcherViews = () => buildWebDesktopLauncherApps([], "desktop").filter((app) => isOsViewDestinationPath(app.path)).map((app) => app.name);

beforeEach(() => {
  useBlackboardAvailability.setState({ available: null });
  useDesktopMode.setState({ mode: "desktop", previousMode: null, _hydrated: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("flag off", () => {
  it("hides the mode from the view list and the launcher", () => {
    useBlackboardAvailability.setState({ available: false });
    expect(modes()).toEqual(["canvas", "desktop"]);
    expect(launcherViews()).toEqual(["Web Canvas"]);
  });

  it("treats the gateway's closed gate as off, so the shell never offers the mode", async () => {
    vi.stubGlobal("fetch", gatewayWithGate(false));
    await probeBlackboardAvailability("http://gateway");
    expect(useBlackboardAvailability.getState().available).toBe(false);
    expect(modes()).not.toContain("blackboard");
  });

  it("refuses to switch to the blackboard, from the store or the launcher destination", () => {
    useBlackboardAvailability.setState({ available: false });
    useDesktopMode.getState().setMode("blackboard");
    expect(useDesktopMode.getState().mode).toBe("desktop");
    const launch = resolveWebDesktopBuiltInLaunch(OS_VIEW_DESTINATION_PATHS.blackboard);
    expect(launch).toEqual({ kind: "os-view", mode: "blackboard" });
    useDesktopMode.getState().setMode("blackboard");
    expect(useDesktopMode.getState().mode).toBe("desktop");
  });

  it("treats a failed or unreachable check as off", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(500)));
    await probeBlackboardAvailability("");
    expect(useBlackboardAvailability.getState().available).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    await probeBlackboardAvailability("");
    expect(useBlackboardAvailability.getState().available).toBe(false);
  });

  it("moves a saved blackboard preference back to Desktop and shows Desktop", async () => {
    useDesktopMode.setState({ mode: "blackboard" });
    vi.stubGlobal("fetch", gatewayWithGate(false));
    render(<WebOsViewSwitch gatewayUrl="http://gateway"><p>desktop here</p></WebOsViewSwitch>);
    expect(await screen.findByText("desktop here")).toBeTruthy();
    expect(useDesktopMode.getState().mode).toBe("desktop");
  });
});

describe("where the blackboard is not offered", () => {
  it("never asks the gateway from a shared view, and keeps Desktop", async () => {
    const fetchMock = gatewayWithGate(true);
    vi.stubGlobal("fetch", fetchMock);
    useDesktopMode.setState({ mode: "blackboard" });
    render(<WebOsViewSwitch gatewayUrl="http://gateway" offered={false}><p>desktop here</p></WebOsViewSwitch>);
    expect(await screen.findByText("desktop here")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(modes()).not.toContain("blackboard");
  });

  it("never asks the gateway inside the hosted Electron shell", async () => {
    const fetchMock = gatewayWithGate(true);
    vi.stubGlobal("fetch", fetchMock);
    window.history.replaceState({}, "", "/vm/alice?embed=electron");
    render(<WebOsViewSwitch gatewayUrl="http://gateway"><p>desktop here</p></WebOsViewSwitch>);
    expect(await screen.findByText("desktop here")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    window.history.replaceState({}, "", "/");
  });
});

describe("flag on", () => {
  it("offers the mode in the view list and the launcher once the gateway says yes", async () => {
    vi.stubGlobal("fetch", gatewayWithGate(true));
    await probeBlackboardAvailability("http://gateway");
    expect(modes()).toEqual(["canvas", "desktop", "blackboard"]);
    expect(launcherViews()).toEqual(["Web Canvas", "Blackboard"]);
  });

  it("is a known mode with its own launcher destination", () => {
    expect(normalizeOsViewMode("blackboard")).toBe("blackboard");
    expect(normalizeOsViewMode("nonsense")).toBe("desktop");
    expect(isOsViewDestinationPath(OS_VIEW_DESTINATION_PATHS.blackboard)).toBe(true);
  });

  it("lists the blackboard in Web Canvas's view menu and switches to it", async () => {
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "canvas" });
    render(<CanvasToolbar />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Workspace view" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Blackboard view" }));
    expect(useDesktopMode.getState().mode).toBe("blackboard");
  });
});

describe("switching views", () => {
  it("keeps open apps and the Chat while the blackboard is shown, and returns to them", async () => {
    useBlackboardAvailability.setState({ available: true });
    vi.stubGlobal("fetch", gatewayWithGate(true));
    useWindowManager.getState().openWindow("Chat", "__chat__", 0);
    useWindowManager.getState().openWindow("Files", "__file-browser__", 0);
    const before = useWindowManager.getState().windows.map((window) => window.path);
    const chat = { id: "chat-identity" };
    function Desktop() {
      return <p>desktop with {chat.id}</p>;
    }
    render(<WebOsViewSwitch gatewayUrl="http://gateway"><Desktop /></WebOsViewSwitch>);
    act(() => useDesktopMode.getState().setMode("blackboard"));
    expect(await screen.findByRole("main", { name: "Blackboard" })).toBeTruthy();
    expect(screen.queryByText(/desktop with/)).toBeNull();
    act(() => useDesktopMode.getState().setMode("desktop"));
    expect(screen.getByText("desktop with chat-identity")).toBeTruthy();
    expect(useWindowManager.getState().windows.map((window) => window.path)).toEqual(before);
  });

  it("offers a way back to Desktop from the blackboard", async () => {
    const { BlackboardSurface } = await vi.importActual<typeof import("../../../shell/src/blackboard/BlackboardSurface")>("../../../shell/src/blackboard/BlackboardSurface");
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "blackboard" });
    vi.stubGlobal("fetch", gatewayWithGate(true));
    render(<QueryClientProvider client={new QueryClient()}><BlackboardSurface gatewayUrl="http://gateway" /></QueryClientProvider>);
    fireEvent.pointerDown(screen.getByRole("button", { name: "System" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Desktop" }));
    expect(useDesktopMode.getState().mode).toBe("desktop");
  });
});

describe("existing owners", () => {
  it("keep a saved Desktop or Canvas mode whatever the gate says", async () => {
    for (const enabled of [true, false]) {
      useDesktopMode.setState({ mode: "canvas" });
      vi.stubGlobal("fetch", gatewayWithGate(enabled));
      await probeBlackboardAvailability("http://gateway");
      expect(useDesktopMode.getState().mode).toBe("canvas");
    }
  });

  it("restore a saved blackboard mode from storage and keep it while the gate is open", async () => {
    localStorage.setItem("matrix-os-desktop-mode", JSON.stringify({ state: { mode: "blackboard" }, version: 0 }));
    await useDesktopMode.persist.rehydrate();
    expect(useDesktopMode.getState().mode).toBe("blackboard");
    vi.stubGlobal("fetch", gatewayWithGate(true));
    await probeBlackboardAvailability("http://gateway");
    expect(useDesktopMode.getState().mode).toBe("blackboard");
  });
});

describe("before the presentation resolves", () => {
  it("draws no Desktop chrome for a saved blackboard mode, before hydration or the gateway's answer", () => {
    useDesktopMode.setState({ mode: "blackboard", _hydrated: false });
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    const { container } = render(<WebOsViewSwitch gatewayUrl=""><p>desktop chrome</p></WebOsViewSwitch>);
    expect(screen.queryByText("desktop chrome")).toBeNull();
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
  });

  it("draws the blackboard, not Desktop, when the restored mode is the blackboard and the gate is open", () => {
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "blackboard", _hydrated: false });
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    render(<WebOsViewSwitch gatewayUrl=""><p>desktop chrome</p></WebOsViewSwitch>);
    expect(screen.getByRole("main", { name: "Blackboard" })).toBeTruthy();
    expect(screen.queryByText("desktop chrome")).toBeNull();
  });
});

describe("Electron Desktop reads the blackboard mode only through its gate", () => {
  it("keeps a saved blackboard while the gate is unknown or open and reads it as Desktop once closed", async () => {
    const { normalizeNativeDesktopMode } = await import("../../../desktop/src/renderer/src/stores/native-desktop-mode");
    expect(normalizeNativeDesktopMode("blackboard", null)).toBe("blackboard");
    expect(normalizeNativeDesktopMode("blackboard", true)).toBe("blackboard");
    expect(normalizeNativeDesktopMode("blackboard", false)).toBe("desktop");
    expect(normalizeNativeDesktopMode("canvas")).toBe("canvas");
  });
});
