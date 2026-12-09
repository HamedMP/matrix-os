import { describe, expect, it, vi } from "vitest";
import { createCdpScreencast } from "../../packages/gateway/src/shared-browser/cdp-screencast.js";
import { createSharedBrowserBroker } from "../../packages/gateway/src/shared-browser/broker.js";

/**
 * V1b step 3: the live view's frames come from `Page.startScreencast` on the agent's page session. Every
 * frame is acknowledged (or Chrome stops sending), frames are throttled to about 2 per second, other sessions'
 * frames and oversized or malformed ones are dropped, and stopping ends the screencast in Chrome.
 */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64");
const frame = (sessionId: string, ack: number, data = JPEG) => ({ method: "Page.screencastFrame", sessionId, params: {
  data, sessionId: ack, metadata: { deviceWidth: 1280, deviceHeight: 800, scrollOffsetX: 0, scrollOffsetY: 120, timestamp: 1 } } });

function setup() {
  let clock = 1_000;
  const request = vi.fn(async (_method: string, _params: Record<string, unknown>, _session?: string) => ({}));
  const cast = createCdpScreencast({ request, now: () => clock });
  return { cast, request, tick: (ms: number) => { clock += ms; } };
}

describe("CDP screencast", () => {
  it("starts a small JPEG screencast on the page session and stops it", async () => {
    const s = setup();
    const stop = s.cast.start("sess-1", vi.fn());
    await vi.waitFor(() => expect(s.request).toHaveBeenCalledWith("Page.startScreencast",
      expect.objectContaining({ format: "jpeg", maxWidth: 1280, maxHeight: 1280 }), "sess-1"));
    stop();
    await vi.waitFor(() => expect(s.request).toHaveBeenCalledWith("Page.stopScreencast", {}, "sess-1"));
  });

  it("acks every frame, forwards at most one per 500 ms, and ignores other sessions", async () => {
    const s = setup();
    const onFrame = vi.fn();
    s.cast.start("sess-1", onFrame);
    expect(s.cast.handle(frame("sess-1", 1))).toBe(true);
    expect(s.cast.handle(frame("sess-1", 2))).toBe(true); // within 500 ms: acked, not forwarded
    s.tick(500);
    expect(s.cast.handle(frame("sess-1", 3))).toBe(true);
    expect(s.cast.handle(frame("sess-2", 4))).toBe(false);
    expect(s.cast.handle({ method: "Page.loadEventFired", sessionId: "sess-1", params: {} })).toBe(false);
    expect(onFrame).toHaveBeenCalledTimes(2);
    expect(onFrame.mock.calls[0]![0]).toMatchObject({ cssWidth: 1280, cssHeight: 800, scrollX: 0, scrollY: 120 });
    expect(Buffer.from(onFrame.mock.calls[0]![0].data)).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const acks = s.request.mock.calls.filter(([method]) => method === "Page.screencastFrameAck").map(([, params]) => params.sessionId);
    expect(acks).toEqual([1, 2, 3]);
  });

  it("drops oversized or malformed frames but still acks them", () => {
    const s = setup();
    const onFrame = vi.fn();
    s.cast.start("sess-1", onFrame);
    s.cast.handle(frame("sess-1", 1, "A".repeat(3_000_000)));
    s.cast.handle({ method: "Page.screencastFrame", sessionId: "sess-1", params: { data: JPEG, sessionId: 2, metadata: { deviceWidth: -1 } } });
    expect(onFrame).not.toHaveBeenCalled();
    expect(s.request.mock.calls.filter(([method]) => method === "Page.screencastFrameAck")).toHaveLength(2);
  });

  it("is offered by the broker only for a ledger run open on it", async () => {
    const stop = vi.fn();
    const driver = { execute: vi.fn(async () => ({ success: true, observationId: "obs-1", content: "ok" })), invalidateObservation: vi.fn(), detach: vi.fn(async () => {}),
      screencast: vi.fn(() => stop) };
    const ledger = { computerName: "Main computer", start: vi.fn(async () => "brun_1"), awaitBrowsing: vi.fn(async () => "browsing" as const),
      gate: vi.fn(async () => ({ kind: "allow" as const })), awaitDecision: vi.fn(async () => ({ kind: "pending" as const })), step: vi.fn(async () => {}), finish: vi.fn(async () => {}) };
    const broker = createSharedBrowserBroker({ ownerId: "owner", driver: driver as never, setHumanControl: async () => {}, runTtlMs: 60_000, drainTimeoutMs: 100, runLedger: ledger });
    const binding = { ownerId: "owner", chatId: "c", runId: "r", harness: "pi" as const };
    const controller = new AbortController();
    const grant = broker.openRun(binding, controller.signal);
    expect(broker.screencastFor("brun_1")).toBeNull(); // not started in the ledger yet
    await broker.execute(binding, { action: "snapshot" }, controller.signal);
    const source = broker.screencastFor("brun_1")!;
    expect(broker.screencastFor("brun_other")).toBeNull();
    const onFrame = vi.fn();
    expect(source.start(onFrame)).toBe(stop);
    expect(driver.screencast).toHaveBeenCalledWith(onFrame);
    await grant.close();
    expect(broker.screencastFor("brun_1")).toBeNull();
    await broker.close();
  });

  it("forwards nothing after stop", () => {
    const s = setup();
    const onFrame = vi.fn();
    s.cast.start("sess-1", onFrame)();
    expect(s.cast.handle(frame("sess-1", 1))).toBe(false);
    expect(onFrame).not.toHaveBeenCalled();
  });
});
