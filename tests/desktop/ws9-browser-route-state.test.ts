import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

const native = vi.hoisted(() => ({ onEvent: vi.fn(), invoke: vi.fn(async () => ({ states: [] })) }));
vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({ invoke: native.invoke, onEvent: native.onEvent }));

import { useBrowserRouteState, wireBrowserRouteState } from "../../desktop/src/renderer/src/stores/browser-route-state";

/** Codex r2 P1: main reports route loss (browser:route-state); the Browser has to hear it. */
describe("WS-9 Electron route state", () => {
  afterEach(() => {
    native.onEvent.mockReset();
    native.invoke.mockReset();
    native.invoke.mockResolvedValue({ states: [] });
    useBrowserRouteState.setState({ states: {} });
  });

  it("keeps each computer's latest route state and forgets them when unwired", () => {
    const cleanup = vi.fn();
    native.onEvent.mockReturnValue(cleanup);
    const dispose = wireBrowserRouteState();
    const [channel, receive] = native.onEvent.mock.calls[0] as [string, (event: { computerId: string; state: string }) => void];
    expect(channel).toBe("browser:route-state");
    receive({ computerId: "primary", state: "reconnecting" });
    receive({ computerId: "primary", state: "lost" });
    receive({ computerId: "build", state: "connected" });
    expect(useBrowserRouteState.getState().states).toEqual({ primary: "lost", build: "connected" });
    dispose();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(useBrowserRouteState.getState().states).toEqual({});
  });

  it("shares one listener between Browsers and forgets only when the last one lets go", () => {
    const cleanup = vi.fn();
    native.onEvent.mockReturnValue(cleanup);
    const first = wireBrowserRouteState();
    const second = wireBrowserRouteState();
    expect(native.onEvent).toHaveBeenCalledTimes(1);
    (native.onEvent.mock.calls[0]![1] as (event: { computerId: string; state: string }) => void)({ computerId: "primary", state: "lost" });
    first(); first();
    expect(cleanup).not.toHaveBeenCalled();
    expect(useBrowserRouteState.getState().states).toEqual({ primary: "lost" });
    second();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(useBrowserRouteState.getState().states).toEqual({});
  });

  it("reads the routes' current state when a Browser mounts, without overriding a newer event (Codex r3 P1)", async () => {
    // A route that died while no Browser was mounted must still show its loss bar.
    let answer!: (value: { states: Array<{ computerId: string; state: string }> }) => void;
    native.invoke.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    native.onEvent.mockReturnValue(() => {});
    const dispose = wireBrowserRouteState();
    onTestFinished(dispose);
    expect(native.invoke).toHaveBeenCalledWith("browser:route-states", {});
    const receive = native.onEvent.mock.calls[0]![1] as (event: { computerId: string; state: string }) => void;
    receive({ computerId: "build", state: "connected" });
    answer({ states: [{ computerId: "primary", state: "lost" }, { computerId: "build", state: "lost" }] });
    await vi.waitFor(() => expect(useBrowserRouteState.getState().states.primary).toBe("lost"));
    expect(useBrowserRouteState.getState().states.build).toBe("connected");
  });

  it("holds at most 32 computers", () => {
    native.onEvent.mockReturnValue(() => {});
    const dispose = wireBrowserRouteState();
    onTestFinished(dispose);
    const receive = native.onEvent.mock.calls[0]![1] as (event: { computerId: string; state: string }) => void;
    for (let index = 0; index < 40; index += 1) receive({ computerId: `c${index}`, state: "lost" });
    const states = useBrowserRouteState.getState().states;
    expect(Object.keys(states)).toHaveLength(32);
    expect(states.c39).toBe("lost");
    expect(states.c0).toBeUndefined();
  });
});
