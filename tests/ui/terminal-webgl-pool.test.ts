// Detects: terminals losing their WebGL context (Chromium keeps ~16 per page and
// silently drops the oldest) or WebGL creation delaying a terminal's first paint
// (spec 2772 agent-status S7, P9).
import { describe, expect, it, vi } from "vitest";
import { afterFirstPaint, createWebglPool } from "../../packages/ui/src/terminal/webgl-pool.js";

describe("WebGL context pool", () => {
  it("holds at most `max` contexts and evicts the least recently used", () => {
    const pool = createWebglPool({ max: 2 });
    const evicted: string[] = [];
    const a = pool.acquire(() => evicted.push("a"));
    const b = pool.acquire(() => evicted.push("b"));
    a.touch();
    pool.acquire(() => evicted.push("c"));
    expect(evicted).toEqual(["b"]);
    expect(pool.size()).toBe(2);
    expect(b.held()).toBe(false);
    expect(a.held()).toBe(true);
  });

  it("frees a slot on release, and a released lease is never evicted", () => {
    const pool = createWebglPool({ max: 1 });
    const evict = vi.fn();
    const a = pool.acquire(evict);
    a.release();
    a.release();
    expect(pool.size()).toBe(0);
    pool.acquire(() => undefined);
    expect(evict).not.toHaveBeenCalled();
  });

  it("keeps going when an eviction callback throws", () => {
    const pool = createWebglPool({ max: 1 });
    pool.acquire(() => { throw new Error("dispose failed"); });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const next = pool.acquire(() => undefined);
    expect(next.held()).toBe(true);
    expect(pool.size()).toBe(1);
    warn.mockRestore();
  });
});

describe("afterFirstPaint", () => {
  it("runs after two animation frames and can be cancelled", () => {
    const frames: Array<() => void> = [];
    const raf = (callback: () => void) => { frames.push(callback); return frames.length; };
    const run = vi.fn();
    afterFirstPaint(run, { requestFrame: raf, cancelFrame: () => undefined });
    frames.shift()!();
    expect(run).not.toHaveBeenCalled();
    frames.shift()!();
    expect(run).toHaveBeenCalledTimes(1);

    const cancelled = vi.fn();
    const cancel = afterFirstPaint(cancelled, { requestFrame: raf, cancelFrame: () => undefined });
    cancel();
    while (frames.length > 0) frames.shift()!();
    expect(cancelled).not.toHaveBeenCalled();
  });

  it("works when the host runs frame callbacks synchronously", () => {
    const run = vi.fn();
    afterFirstPaint(run, { requestFrame: (callback) => { callback(); return 1; }, cancelFrame: () => undefined });
    expect(run).toHaveBeenCalledTimes(1);
  });
});
