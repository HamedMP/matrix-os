// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EmbedHost from "../../desktop/src/renderer/src/features/embeds/EmbedHost";
import {
  clipNativeBounds,
  reserveNativeViewport,
  resetNativeViewportForTests,
} from "../../desktop/src/renderer/src/features/embeds/native-viewport";
import { invoke, onEvent } from "../../desktop/src/renderer/src/lib/operator";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useUi } from "../../desktop/src/renderer/src/stores/ui";

vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({
  invoke: vi.fn(),
  onEvent: vi.fn(() => () => undefined),
}));

/**
 * D53 (interfaces.md; requests/ws14-ws9-native-talk-bounds.md): Talk reserves a footer and releases
 * the overlay lease, so native views must stay interactive without covering Pause and End. WS-9
 * clips every native view to the window minus the reserved footer, applies the clipped bounds
 * before any attach (also while a lease detaches the view), and acknowledges each reservation.
 */
describe("clipNativeBounds", () => {
  const viewport = { width: 1200, height: 800 };

  it("keeps a view that fits, and cuts a Canvas window that extends below the usable area", () => {
    expect(clipNativeBounds({ x: 10, y: 20, width: 300, height: 200 }, viewport, 0)).toEqual({ x: 10, y: 20, width: 300, height: 200 });
    expect(clipNativeBounds({ x: 10, y: 600, width: 300, height: 400 }, viewport, 96)).toEqual({ x: 10, y: 600, width: 300, height: 104 });
  });

  it("gives a view wholly under the footer zero height, never negative", () => {
    expect(clipNativeBounds({ x: 10, y: 750, width: 300, height: 200 }, viewport, 96)).toMatchObject({ y: 750, width: 300, height: 0 });
  });

  it("never moves a view's origin: a Canvas window partly off-screen keeps its page aligned", () => {
    expect(clipNativeBounds({ x: -180, y: 75, width: 450, height: 900 }, viewport, 96)).toEqual({ x: -180, y: 75, width: 450, height: 629 });
    expect(clipNativeBounds({ x: -180, y: -40, width: 450, height: 900 }, viewport, 0)).toEqual({ x: -180, y: -40, width: 450, height: 900 });
  });

  it("keeps the corner radius", () => {
    expect(clipNativeBounds({ x: 0, y: 0, width: 100, height: 100, cornerRadius: 12 }, viewport, 0).cornerRadius).toBe(12);
  });
});

describe("Native views during Talk (EmbedHost + reserveNativeViewport)", () => {
  let openResolve: ((value: { embedId: string; state: "ready" }) => void) | null = null;
  let rect = { left: 10, top: 500, width: 300, height: 400 };
  let setBoundsResult = true;
  const calls = () => vi.mocked(invoke).mock.calls.map(([channel, payload]) => ({ channel, payload: payload as Record<string, unknown> }));

  beforeEach(() => {
    resetNativeViewportForTests();
    vi.mocked(invoke).mockReset();
    vi.mocked(onEvent).mockReturnValue(() => undefined);
    useConnection.setState(useConnection.getInitialState(), true);
    useUi.setState(useUi.getInitialState(), true);
    useConnection.setState({ runtimeSlot: "primary" });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    openResolve = null;
    setBoundsResult = true;
    rect = { left: 10, top: 500, width: 300, height: 400 };
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === "embed:open") return new Promise((resolve) => { openResolve = resolve as typeof openResolve; });
      if (channel === "embed:set-bounds") return Promise.resolve({ ok: setBoundsResult });
      if (channel === "embed:deactivate") return Promise.resolve({ ok: true, snapshotDataUrl: null });
      return Promise.resolve({ ok: true });
    }) as typeof invoke);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
      x: rect.left, y: rect.top, left: rect.left, top: rect.top,
      right: rect.left + rect.width, bottom: rect.top + rect.height,
      width: rect.width, height: rect.height, toJSON: () => ({}),
    }) as DOMRect);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openEmbed() {
    const view = render(<EmbedHost kind="hosted-shell" active />);
    await waitFor(() => expect(openResolve).not.toBeNull());
    await act(async () => { openResolve!({ embedId: "embed-1", state: "ready" }); });
    return view;
  }

  it("marks the host, clips to the reserved footer and acknowledges the reservation", async () => {
    const { container } = await openEmbed();
    expect(container.querySelector("[data-native-embed-host]")?.getAttribute("data-native-embed-host")).toBe("active");
    vi.mocked(invoke).mockClear();

    let reservation!: ReturnType<typeof reserveNativeViewport>;
    act(() => { reservation = reserveNativeViewport({ bottom: 96 }); });
    await expect(reservation.applied).resolves.toBe(true);
    expect(calls().filter((call) => call.channel === "embed:set-bounds").at(-1)?.payload).toMatchObject({
      embedId: "embed-1",
      bounds: { x: 10, y: 500, width: 300, height: 204 },
    });

    vi.mocked(invoke).mockClear();
    act(() => reservation.release());
    await waitFor(() => expect(calls().filter((call) => call.channel === "embed:set-bounds").at(-1)?.payload)
      .toMatchObject({ bounds: { y: 500, height: 400 } }));
  });

  it("clips a view the overlay lease detached, then sends bounds before reattaching it", async () => {
    const { container } = await openEmbed();
    act(() => useUi.getState().acquireRendererOverlay());
    await waitFor(() => expect(container.querySelector("[data-native-embed-host]")?.getAttribute("data-native-embed-host")).toBe("detached"));

    vi.mocked(invoke).mockClear();
    let reservation!: ReturnType<typeof reserveNativeViewport>;
    act(() => { reservation = reserveNativeViewport({ bottom: 96 }); });
    await expect(reservation.applied).resolves.toBe(true);
    expect(calls().some((call) => call.channel === "embed:set-bounds" && (call.payload.bounds as { height: number }).height === 204)).toBe(true);

    vi.mocked(invoke).mockClear();
    act(() => useUi.getState().releaseRendererOverlay());
    await waitFor(() => expect(calls().some((call) => call.channel === "embed:set-active" && call.payload.active === true)).toBe(true));
    const order = calls().map((call) => call.channel);
    expect(order.indexOf("embed:set-bounds")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("embed:set-bounds")).toBeLessThan(order.indexOf("embed:set-active"));
  });

  it("reports a superseded reservation as not applied, and a failed set-bounds as not applied", async () => {
    await openEmbed();
    let first!: ReturnType<typeof reserveNativeViewport>;
    let second!: ReturnType<typeof reserveNativeViewport>;
    act(() => {
      first = reserveNativeViewport({ bottom: 96 });
      second = reserveNativeViewport({ bottom: 120 });
    });
    await expect(first.applied).resolves.toBe(false);
    await expect(second.applied).resolves.toBe(true);

    setBoundsResult = false;
    let third!: ReturnType<typeof reserveNativeViewport>;
    act(() => { third = reserveNativeViewport({ bottom: 140 }); });
    await expect(third.applied).resolves.toBe(false);
  });

  it("applies the reservation to a view that opens after it, before the view is shown", async () => {
    let reservation!: ReturnType<typeof reserveNativeViewport>;
    act(() => { reservation = reserveNativeViewport({ bottom: 96 }); });
    await expect(reservation.applied).resolves.toBe(true);
    render(<EmbedHost kind="hosted-shell" active />);
    await waitFor(() => expect(calls().some((call) => call.channel === "embed:open")).toBe(true));
    const open = calls().find((call) => call.channel === "embed:open")!;
    expect(open.payload.bounds).toMatchObject({ y: 500, height: 204 });
  });

  it("acknowledges with no native view open", async () => {
    await expect(reserveNativeViewport({ bottom: 96 }).applied).resolves.toBe(true);
  });
});
