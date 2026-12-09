import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserViewRelay, type ScreencastFrame, type ViewSink } from "../../packages/gateway/src/browser-runs/view-relay.js";

/**
 * Spec 2787 browser-use §Watching and control: the gateway relays one CDP screencast per watched run to
 * its viewers over `WS /ws/browser/runs/:runId/view`. Limits from §Resource management: 8 viewers per owner,
 * stale after 5 s, idle viewers closed after 60 s, at most 2 frames queued per viewer, single-use 60 s tickets.
 */
function sink(options: { accept?: () => boolean } = {}) {
  const sent: Array<{ json?: unknown; bytes?: number }> = [];
  let closed = false;
  const value: ViewSink = {
    sendJson: (message) => { if (options.accept && !options.accept()) return false; sent.push({ json: message }); return true; },
    sendBinary: (bytes) => { if (options.accept && !options.accept()) return false; sent.push({ bytes: bytes.byteLength }); return true; },
    close: () => { closed = true; },
  };
  return { value, sent, isClosed: () => closed };
}

function source() {
  let emit: ((frame: ScreencastFrame) => void) | null = null;
  const stop = vi.fn();
  const start = vi.fn((onFrame: (frame: ScreencastFrame) => void) => { emit = onFrame; return stop; });
  const frame = (size = 10): ScreencastFrame => ({ data: new Uint8Array(size), cssWidth: 1280, cssHeight: 800, scrollX: 0, scrollY: 0, ts: 1 });
  return { start, stop, push: (size?: number) => emit?.(frame(size)) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("browser view relay", () => {
  it("starts one screencast per run, sends meta then a frame header and its JPEG to every viewer", () => {
    const cast = source();
    const relay = createBrowserViewRelay({ sourceFor: () => ({ windowId: "win_1", start: cast.start }), stateFor: () => ({ state: "browsing", phase: "agent" }) });
    const a = sink(); const b = sink();
    relay.attach({ ownerId: "owner", runId: "run_1", sink: a.value });
    relay.attach({ ownerId: "owner", runId: "run_1", sink: b.value });
    expect(cast.start).toHaveBeenCalledOnce();

    cast.push(64);
    for (const viewer of [a, b]) {
      expect(viewer.sent[0]).toEqual({ json: { t: "meta", runId: "run_1", windowId: "win_1" } });
      expect(viewer.sent[1]).toEqual({ json: { t: "state", state: "browsing", phase: "agent" } });
      expect(viewer.sent[2]).toMatchObject({ json: { t: "frame", seq: 1, cssWidth: 1280, cssHeight: 800 } });
      expect(viewer.sent[3]).toEqual({ bytes: 64 });
    }
    relay.close();
  });

  it("stops the screencast when the last viewer leaves", () => {
    const cast = source();
    const relay = createBrowserViewRelay({ sourceFor: () => ({ windowId: "win_1", start: cast.start }), stateFor: () => null });
    const a = relay.attach({ ownerId: "owner", runId: "run_1", sink: sink().value })!;
    const b = relay.attach({ ownerId: "owner", runId: "run_1", sink: sink().value })!;
    a.detach();
    expect(cast.stop).not.toHaveBeenCalled();
    b.detach();
    expect(cast.stop).toHaveBeenCalledOnce();
    relay.close();
  });

  it("refuses a ninth viewer for the same owner and a run with no window", () => {
    const relay = createBrowserViewRelay({ sourceFor: (runId) => runId === "gone" ? null : { windowId: "w", start: source().start }, stateFor: () => null });
    for (let index = 0; index < 8; index += 1) expect(relay.attach({ ownerId: "owner", runId: `run_${index}`, sink: sink().value })).not.toBeNull();
    expect(relay.attach({ ownerId: "owner", runId: "run_9", sink: sink().value })).toBeNull();
    expect(relay.attach({ ownerId: "other", runId: "gone", sink: sink().value })).toBeNull();
    relay.close();
  });

  it("keeps at most two frames for a slow viewer, dropping the oldest", () => {
    const cast = source();
    let open = false;
    const slow = sink({ accept: () => open });
    const relay = createBrowserViewRelay({ sourceFor: () => ({ windowId: "w", start: cast.start }), stateFor: () => null });
    relay.attach({ ownerId: "owner", runId: "run_1", sink: slow.value });
    for (const size of [1, 2, 3, 4]) cast.push(size);
    open = true;
    cast.push(5);
    const frames = slow.sent.filter((entry) => entry.bytes !== undefined).map((entry) => entry.bytes);
    // Frames 4 and 5 survive (newest two); 1–3 were dropped while the viewer was backed up.
    expect(frames).toEqual([4, 5]);
    relay.close();
  });

  it("says the view is stale after 5 s without frames, and closes an idle viewer after 60 s", () => {
    const cast = source();
    const viewer = sink();
    const relay = createBrowserViewRelay({ sourceFor: () => ({ windowId: "w", start: cast.start }), stateFor: () => null });
    relay.attach({ ownerId: "owner", runId: "run_1", sink: viewer.value });
    cast.push();
    vi.advanceTimersByTime(5_001);
    expect(viewer.sent.at(-1)).toEqual({ json: { t: "stale" } });
    vi.advanceTimersByTime(55_000);
    expect(viewer.isClosed()).toBe(true);
    expect(cast.stop).toHaveBeenCalledOnce();
    relay.close();
  });

  it("pushes run state changes to the run's viewers", () => {
    let state = { state: "browsing" as const, phase: "agent" as const } as { state: string; phase: string };
    const viewer = sink();
    const relay = createBrowserViewRelay({ sourceFor: () => ({ windowId: "w", start: source().start }), stateFor: () => state as never });
    relay.attach({ ownerId: "owner", runId: "run_1", sink: viewer.value });
    state = { state: "owner_control", phase: "human" };
    relay.notifyState("run_1");
    expect(viewer.sent.at(-1)).toEqual({ json: { t: "state", state: "owner_control", phase: "human" } });
    relay.close();
  });

  it("redeems a view ticket once, only for its owner and run, within 60 s", () => {
    const relay = createBrowserViewRelay({ sourceFor: () => null, stateFor: () => null });
    const ticket = relay.issueTicket("owner", "run_1");
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(relay.redeemTicket(ticket, "other", "run_1")).toBe(false);
    expect(relay.redeemTicket(ticket, "owner", "run_2")).toBe(false);
    expect(relay.redeemTicket(ticket, "owner", "run_1")).toBe(true);
    expect(relay.redeemTicket(ticket, "owner", "run_1")).toBe(false);
    const late = relay.issueTicket("owner", "run_1");
    vi.advanceTimersByTime(60_001);
    expect(relay.redeemTicket(late, "owner", "run_1")).toBe(false);
    relay.close();
  });

  it("closes every viewer and stops every screencast on shutdown", () => {
    const cast = source();
    const viewer = sink();
    const relay = createBrowserViewRelay({ sourceFor: () => ({ windowId: "w", start: cast.start }), stateFor: () => null });
    relay.attach({ ownerId: "owner", runId: "run_1", sink: viewer.value });
    relay.close();
    expect(viewer.isClosed()).toBe(true);
    expect(cast.stop).toHaveBeenCalledOnce();
    expect(relay.attach({ ownerId: "owner", runId: "run_1", sink: sink().value })).toBeNull();
  });
});
