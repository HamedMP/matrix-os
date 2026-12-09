import { describe, expect, it, vi } from "vitest";
import { createBrowserViewWiring } from "../../packages/gateway/src/browser-runs/view-wiring.js";

/**
 * V1b step 4: the gateway's live-view composition. A ticket records the run's window and state; a viewer
 * then gets the broker's screencast for that run. No window, no open run or no broker means nothing to watch.
 */
const run = (runId: string, windowId: string | null = "win_1") => ({ runId, windowId, state: "browsing", phase: "agent" });
const sink = () => ({ sendJson: vi.fn(() => true), sendBinary: vi.fn(() => true), close: vi.fn() });

describe("browser view wiring", () => {
  it("issues a 60 s ticket and streams the broker's screencast for that run", () => {
    const stop = vi.fn();
    const start = vi.fn(() => stop);
    const view = createBrowserViewWiring({ ownerId: "owner", screencastFor: (id) => id === "brun_1" ? { start } : null, now: () => 1_000 });
    const issued = view.viewTicket(run("brun_1"));
    expect(issued.expiresAt).toBe(new Date(61_000).toISOString());
    expect(view.relay.redeemTicket(issued.ticket, "owner", "brun_1")).toBe(true);
    const viewer = sink();
    const handle = view.relay.attach({ ownerId: "owner", runId: "brun_1", sink: viewer })!;
    expect(viewer.sendJson).toHaveBeenCalledWith({ t: "meta", runId: "brun_1", windowId: "win_1" });
    expect(viewer.sendJson).toHaveBeenCalledWith({ t: "state", state: "browsing", phase: "agent" });
    expect(start).toHaveBeenCalledOnce();
    handle.detach();
    expect(stop).toHaveBeenCalledOnce();
    view.close();
  });

  it("has nothing to watch without a window, an open run or a broker", () => {
    const start = vi.fn(() => () => {});
    const view = createBrowserViewWiring({ ownerId: "owner", screencastFor: () => ({ start }) });
    view.viewTicket(run("brun_queued", null));
    expect(view.relay.attach({ ownerId: "owner", runId: "brun_queued", sink: sink() })).toBeNull();
    expect(view.relay.attach({ ownerId: "owner", runId: "brun_never_ticketed", sink: sink() })).toBeNull();
    const noBroker = createBrowserViewWiring({ ownerId: "owner" });
    noBroker.viewTicket(run("brun_1"));
    expect(noBroker.relay.attach({ ownerId: "owner", runId: "brun_1", sink: sink() })).toBeNull();
    expect(start).not.toHaveBeenCalled();
    view.close(); noBroker.close();
  });

  it("keeps at most 64 run records, dropping the oldest", () => {
    const view = createBrowserViewWiring({ ownerId: "owner", screencastFor: () => ({ start: () => () => {} }) });
    for (let i = 0; i < 65; i += 1) view.viewTicket(run(`brun_${i}`));
    expect(view.relay.attach({ ownerId: "owner", runId: "brun_0", sink: sink() })).toBeNull();
    expect(view.relay.attach({ ownerId: "owner", runId: "brun_64", sink: sink() })).not.toBeNull();
    view.close();
  });

  it("maps owner input onto the last frame's size and sends it to the broker, capped at 30 a second", async () => {
    let emit: ((frame: { data: Uint8Array; cssWidth: number; cssHeight: number; scrollX: number; scrollY: number; ts: number }) => void) | null = null;
    const ownerInput = vi.fn(async () => true);
    const view = createBrowserViewWiring({ ownerId: "owner", now: () => 0, ownerInput,
      screencastFor: () => ({ start: (onFrame) => { emit = onFrame; return () => {}; } }) });
    view.viewTicket(run("brun_1"));
    // No frame yet: a tap has no page size to map onto.
    expect(await view.input("brun_1", { t: "tap", seq: 1, x: 0.5, y: 0.5 })).toBe(false);
    view.relay.attach({ ownerId: "owner", runId: "brun_1", sink: sink() });
    emit!({ data: new Uint8Array([1]), cssWidth: 1000, cssHeight: 500, scrollX: 0, scrollY: 0, ts: 0 });
    expect(await view.input("brun_1", { t: "tap", seq: 2, x: 0.5, y: 0.5 })).toBe(true);
    expect(ownerInput).toHaveBeenCalledWith("brun_1", expect.arrayContaining([
      expect.objectContaining({ params: expect.objectContaining({ type: "mousePressed", x: 500, y: 250 }) })]));
    const results = await Promise.all(Array.from({ length: 40 }, () => view.input("brun_1", { t: "text", text: "a" })));
    expect(results.filter(Boolean)).toHaveLength(29);
    view.close();
  });

  it("closes every viewer on shutdown", () => {
    const view = createBrowserViewWiring({ ownerId: "owner", screencastFor: () => ({ start: () => () => {} }) });
    view.viewTicket(run("brun_1"));
    const viewer = sink();
    view.relay.attach({ ownerId: "owner", runId: "brun_1", sink: viewer });
    view.close();
    expect(viewer.close).toHaveBeenCalled();
  });
});
