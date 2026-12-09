// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserRunsClientFor } from "../../packages/client/src/browser/runs-transport.js";
import { useLiveFrame, type BrowserViewSocket } from "../../packages/ui/src/browser-runs/use-live-frame.js";

/**
 * V3: a live tile shows the run's screen. The client asks `browser.stream.open` for a ticket, the host
 * connects the view socket, and each binary JPEG becomes the tile's image (the previous one is released).
 */
const TICKET = { ticket: "A".repeat(43), expiresAt: "2026-12-09T12:01:00.000Z" };

class FakeSocket implements BrowserViewSocket {
  binaryType = "blob";
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  close() { this.closed = true; }
}

beforeEach(() => {
  let n = 0;
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => `blob:frame-${++n}`), revokeObjectURL: vi.fn() }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("browser.stream.open on the client", () => {
  it("calls the registry operation", async () => {
    const call = vi.fn(async () => TICKET);
    const client = browserRunsClientFor({ call } as never);
    await expect(client.openStream!({ runId: "brun_1" })).resolves.toEqual(TICKET);
    expect(call).toHaveBeenCalledWith("browser.stream.open", { runId: "brun_1" }, undefined);
  });
});

describe("useLiveFrame", () => {
  it("connects with a fresh ticket and shows the newest frame, releasing the old one", async () => {
    const socket = new FakeSocket();
    const connect = vi.fn(() => socket);
    const openStream = vi.fn(async () => TICKET);
    const { result, unmount } = renderHook(() => useLiveFrame({ runId: "brun_1", live: true, openStream, connect }));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledWith("brun_1", TICKET.ticket));
    expect(result.current).toBeNull();
    act(() => { socket.onmessage?.({ data: "{\"t\":\"meta\"}" }); });
    expect(result.current).toBeNull();
    act(() => { socket.onmessage?.({ data: new Blob([new Uint8Array([0xff, 0xd8])]) }); });
    expect(result.current).toBe("blob:frame-1");
    act(() => { socket.onmessage?.({ data: new Blob([new Uint8Array([0xff, 0xd8])]) }); });
    expect(result.current).toBe("blob:frame-2");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:frame-1");
    unmount();
    expect(socket.closed).toBe(true);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:frame-2");
  });

  it("does nothing for a run that isn't live, or without a stream or a connector", async () => {
    const openStream = vi.fn(async () => TICKET);
    renderHook(() => useLiveFrame({ runId: "brun_1", live: false, openStream, connect: vi.fn() }));
    renderHook(() => useLiveFrame({ runId: "brun_1", live: true, openStream: undefined, connect: vi.fn() }));
    renderHook(() => useLiveFrame({ runId: "brun_1", live: true, openStream, connect: undefined }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(openStream).not.toHaveBeenCalled();
  });

  it("clears the frame when the socket closes, and survives a refused ticket", async () => {
    const socket = new FakeSocket();
    const { result } = renderHook(() => useLiveFrame({ runId: "brun_1", live: true, openStream: async () => TICKET, connect: () => socket }));
    await vi.waitFor(() => expect(socket.onmessage).not.toBeNull());
    act(() => { socket.onmessage?.({ data: new Blob([new Uint8Array([1])]) }); });
    act(() => { socket.onclose?.(); });
    expect(result.current).toBeNull();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const refused = renderHook(() => useLiveFrame({ runId: "brun_2", live: true, openStream: async () => { throw new Error("denied"); }, connect: vi.fn() }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(refused.result.current).toBeNull();
    warn.mockRestore();
  });
});
