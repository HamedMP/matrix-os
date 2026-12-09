import { describe, expect, it, vi } from "vitest";
import { createSharedBrowserBroker } from "../../packages/gateway/src/shared-browser/broker.js";
import { createInputLimiter, toCdpInput } from "../../packages/gateway/src/shared-browser/cdp-input.js";

/**
 * V2a: while the owner has control, live-view frames become CDP input on the agent's page. Taps and
 * scrolls map normalized points onto the last frame's CSS size; keys are a fixed list; input is rate-capped.
 */
const metrics = { cssWidth: 1280, cssHeight: 800 };

describe("toCdpInput", () => {
  it("turns a tap into a left click at the mapped point", () => {
    expect(toCdpInput({ t: "tap", seq: 1, x: 0.5, y: 0.25 }, metrics)).toEqual([
      { method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 640, y: 200, button: "left", clickCount: 1 } },
      { method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", x: 640, y: 200, button: "left", clickCount: 1 } },
    ]);
  });

  it("turns a scroll into a wheel event and text into inserted text", () => {
    expect(toCdpInput({ t: "scroll", seq: 2, x: 0, y: 1, dx: 0, dy: 120 }, metrics)).toEqual([
      { method: "Input.dispatchMouseEvent", params: { type: "mouseWheel", x: 0, y: 800, deltaX: 0, deltaY: 120 } },
    ]);
    expect(toCdpInput({ t: "text", text: "hello" }, metrics)).toEqual([{ method: "Input.insertText", params: { text: "hello" } }]);
  });

  it("presses and releases a named key, with Enter carrying its text", () => {
    const enter = toCdpInput({ t: "key", key: "Enter" }, metrics)!;
    expect(enter.map((call) => call.params.type)).toEqual(["keyDown", "keyUp"]);
    expect(enter[0]!.params).toMatchObject({ key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    expect(toCdpInput({ t: "key", key: "ArrowDown" }, metrics)![0]!.params).toMatchObject({ key: "ArrowDown", windowsVirtualKeyCode: 40 });
  });

  it("refuses pointer input before any frame told it the page size", () => {
    expect(toCdpInput({ t: "tap", seq: 1, x: 0.5, y: 0.5 }, null)).toBeNull();
    expect(toCdpInput({ t: "text", text: "a" }, null)).not.toBeNull();
  });
});

describe("broker ownerInput", () => {
  it("sends input to the page only while the owner has control of that run", async () => {
    const driver = { execute: vi.fn(async () => ({ success: true, observationId: "obs-1", content: "ok" })), invalidateObservation: vi.fn(), detach: vi.fn(async () => {}),
      input: vi.fn(async () => {}) };
    const ledger = { computerName: "Main computer", start: vi.fn(async () => "brun_1"), awaitBrowsing: vi.fn(async () => "browsing" as const),
      gate: vi.fn(async () => ({ kind: "allow" as const })), awaitDecision: vi.fn(async () => ({ kind: "pending" as const })), step: vi.fn(async () => {}), finish: vi.fn(async () => {}) };
    const broker = createSharedBrowserBroker({ ownerId: "owner", driver: driver as never, setHumanControl: async () => {}, runTtlMs: 60_000, drainTimeoutMs: 100, runLedger: ledger });
    const binding = { ownerId: "owner", chatId: "c", runId: "r", harness: "pi" as const };
    const controller = new AbortController();
    const grant = broker.openRun(binding, controller.signal);
    await broker.execute(binding, { action: "snapshot" }, controller.signal);
    const calls = toCdpInput({ t: "text", text: "hi" }, null)!;

    expect(await broker.ownerInput("brun_1", calls)).toBe(false); // the agent has control
    await broker.control("owner", { action: "takeover" });
    expect(await broker.ownerInput("brun_other", calls)).toBe(false);
    expect(await broker.ownerInput("brun_1", calls)).toBe(true);
    expect(driver.input).toHaveBeenCalledOnce();
    expect(driver.input).toHaveBeenCalledWith(calls, expect.any(AbortSignal));
    await grant.close();
    await broker.close();
  });
});

describe("createInputLimiter", () => {
  it("allows 30 frames a second and refills over time", () => {
    let clock = 0;
    const limiter = createInputLimiter({ perSecond: 30, now: () => clock });
    const allowed = Array.from({ length: 40 }, () => limiter.take()).filter(Boolean).length;
    expect(allowed).toBe(30);
    clock += 1_000;
    expect(limiter.take()).toBe(true);
  });
});
