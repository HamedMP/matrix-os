// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerControlSurface } from "../../packages/ui/src/browser-runs/OwnerControlSurface.js";
import type { BrowserViewSocket } from "../../packages/ui/src/browser-runs/use-live-frame.js";

/**
 * V3 owner input: while the owner has control, the run's screen takes taps, scrolls and keys and sends them
 * as view frames (the gateway turns them into input on the agent's page).
 */
const TICKET = { ticket: "A".repeat(43), expiresAt: "2026-12-09T12:01:00.000Z" };
let socket: BrowserViewSocket & { sent: unknown[] };

beforeEach(() => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:frame-1"), revokeObjectURL: vi.fn() }));
  socket = { binaryType: "blob", onmessage: null, onclose: null, close: vi.fn(), sent: [], send(data: string) { this.sent.push(JSON.parse(data)); } };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function mount() {
  render(<OwnerControlSurface runId="brun_1" openStream={async () => TICKET} connect={() => socket} />);
  await vi.waitFor(() => expect(socket.onmessage).not.toBeNull());
  act(() => { socket.onmessage?.({ data: new Blob([new Uint8Array([0xff, 0xd8])]) }); });
  const screenEl = await screen.findByRole("application", { name: "Agent browser, you have control" });
  const img = screenEl.querySelector("img")!;
  img.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 200, right: 500, bottom: 250, x: 100, y: 50, toJSON: () => ({}) });
  return { screenEl, img };
}

describe("OwnerControlSurface", () => {
  it("sends a tap at the clicked point, normalized to the screen", async () => {
    const { img } = await mount();
    fireEvent.click(img, { clientX: 300, clientY: 100 });
    expect(socket.sent).toEqual([{ t: "tap", seq: 1, x: 0.5, y: 0.25 }]);
  });

  it("sends no tap for a click beside the screen", async () => {
    const { screenEl } = await mount();
    fireEvent.click(screenEl, { clientX: 20, clientY: 20 });
    expect(socket.sent).toEqual([]);
  });

  it("sends scrolls, named keys and typed text", async () => {
    const { screenEl, img } = await mount();
    fireEvent.wheel(img, { clientX: 100, clientY: 250, deltaX: 0, deltaY: 120 });
    fireEvent.keyDown(screenEl, { key: "Enter" });
    fireEvent.keyDown(screenEl, { key: "a" });
    fireEvent.keyDown(screenEl, { key: "Shift" });
    fireEvent.keyDown(screenEl, { key: "c", metaKey: true });
    expect(socket.sent).toEqual([
      { t: "scroll", seq: 1, x: 0, y: 1, dx: 0, dy: 120 },
      { t: "key", key: "Enter" },
      { t: "text", text: "a" },
    ]);
  });
});
