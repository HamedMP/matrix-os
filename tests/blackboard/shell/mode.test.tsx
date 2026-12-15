// @vitest-environment jsdom
// The blackboard as a third Web OS view beside Desktop and Canvas. Faults
// caught: the mode appearing while the gateway gate is closed, a saved
// blackboard preference stranding the owner when the gate closes, the
// launcher offering only two modes, and no way back from the blackboard.
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isOsViewDestinationPath, normalizeOsViewMode, OS_VIEW_DESTINATION_PATHS } from "@matrix-os/contracts";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { probeBlackboardAvailability, useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { buildWebDesktopLauncherApps, resolveWebDesktopBuiltInLaunch } from "../../../shell/src/lib/web-desktop-app-launch";
import { BlackboardSurface } from "../../../shell/src/blackboard/BlackboardSurface";

function respond(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("blackboard OS view", () => {
  beforeEach(() => {
    useBlackboardAvailability.setState({ available: null });
    useDesktopMode.setState({ mode: "desktop", previousMode: null });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("is a known mode with its own launcher destination", () => {
    expect(normalizeOsViewMode("blackboard")).toBe("blackboard");
    expect(normalizeOsViewMode("nonsense")).toBe("desktop");
    expect(isOsViewDestinationPath(OS_VIEW_DESTINATION_PATHS.blackboard)).toBe(true);
    expect(resolveWebDesktopBuiltInLaunch(OS_VIEW_DESTINATION_PATHS.blackboard)).toEqual({ kind: "os-view", mode: "blackboard" });
  });

  it("is offered only once the gateway says the blackboard is on", () => {
    const modes = () => useDesktopMode.getState().visibleModes().map((mode) => mode.id);
    const launcher = () => buildWebDesktopLauncherApps([], "desktop").filter((app) => isOsViewDestinationPath(app.path)).map((app) => app.name);
    expect(modes()).toEqual(["canvas", "desktop"]);
    expect(launcher()).toEqual(["Web Canvas"]);
    useBlackboardAvailability.setState({ available: true });
    expect(modes()).toEqual(["canvas", "desktop", "blackboard"]);
    expect(launcher()).toEqual(["Web Canvas", "Blackboard"]);
  });

  it("asks the gateway once and treats anything but success as off", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(200, { space: {} })));
    await probeBlackboardAvailability("");
    expect(useBlackboardAvailability.getState().available).toBe(true);
    useBlackboardAvailability.setState({ available: null });
    vi.stubGlobal("fetch", vi.fn(async () => respond(404)));
    await probeBlackboardAvailability("");
    expect(useBlackboardAvailability.getState().available).toBe(false);
    useBlackboardAvailability.setState({ available: null });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    await probeBlackboardAvailability("");
    expect(useBlackboardAvailability.getState().available).toBe(false);
  });

  it("returns a saved blackboard preference to Desktop when the gate is closed", async () => {
    useDesktopMode.setState({ mode: "blackboard" });
    vi.stubGlobal("fetch", vi.fn(async () => respond(404)));
    await probeBlackboardAvailability("");
    expect(useDesktopMode.getState().mode).toBe("desktop");
  });

  it("offers a way back to Desktop and Canvas from the blackboard", async () => {
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "blackboard" });
    vi.stubGlobal("fetch", vi.fn(async () => respond(200, { revision: 1, space: { home: null, views: [], theme: { preset: "night" }, composer: { rest: "center", voice: "tap", model: "auto" } } })));
    render(<BlackboardSurface gatewayUrl="" />);
    expect(await screen.findByRole("textbox", { name: /tell matrix/i })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Desktop view" }));
    });
    expect(useDesktopMode.getState().mode).toBe("desktop");
  });
});

describe("Electron Desktop keeps two views", () => {
  it("never stores or loads the blackboard mode", async () => {
    const { normalizeNativeDesktopMode } = await import("../../../desktop/src/renderer/src/stores/native-desktop-mode");
    expect(normalizeNativeDesktopMode("blackboard")).toBe("desktop");
    expect(normalizeNativeDesktopMode("canvas")).toBe("canvas");
  });
});

describe("Web view switch", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps Desktop for an owner whose gate is closed, even with a saved blackboard preference", async () => {
    const { WebOsViewSwitch } = await import("../../../shell/src/blackboard/WebOsViewSwitch");
    useBlackboardAvailability.setState({ available: null });
    useDesktopMode.setState({ mode: "blackboard", previousMode: null });
    vi.stubGlobal("fetch", vi.fn(async () => respond(404)));
    render(<WebOsViewSwitch gatewayUrl=""><p>desktop here</p></WebOsViewSwitch>);
    expect(await screen.findByText("desktop here")).toBeTruthy();
    expect(useDesktopMode.getState().mode).toBe("desktop");
  });
});
