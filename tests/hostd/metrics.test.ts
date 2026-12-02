import { describe, expect, it, vi } from "vitest";
import {
  cpuPercentBetween,
  createHostMetricsReader,
  createVmSampleCache,
  parseLoad1,
  parseMemTotalMiB,
  parseProcStat,
} from "../../packages/hostd/src/metrics.js";

/**
 * Spec 2731 (ENG-623): host and VM metrics for the fleet admin sampler.
 * Faults detected: an unbounded sample map, stale samples kept for VMs that
 * stopped running, CPU computed from a single reading, and a /proc read
 * failure taking down the whole metrics answer.
 */

const sample = (n: number) => ({ actualMiB: n, availableMiB: n, psiSome10: 0, sampledAt: "2026-12-01T10:00:00.000Z" });

describe("VM sample cache", () => {
  it("keeps at most the configured number of VMs, evicting the oldest", () => {
    const cache = createVmSampleCache(3);
    for (let i = 0; i < 5; i += 1) cache.record(`vm_${i}`, sample(i));
    expect(cache.size).toBe(3);
    expect(cache.get("vm_0")).toBeNull();
    expect(cache.get("vm_4")).toEqual(sample(4));
  });

  it("drops samples of VMs that are no longer running", () => {
    const cache = createVmSampleCache();
    cache.record("vm_a", sample(1));
    cache.record("vm_b", sample(2));
    cache.retain(new Set(["vm_b"]));
    expect(cache.get("vm_a")).toBeNull();
    expect(cache.get("vm_b")).toEqual(sample(2));
  });
});

describe("proc parsing", () => {
  it("reads the aggregate CPU line with iowait counted as idle", () => {
    expect(parseProcStat("cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 1 1 1\n")).toEqual({ idle: 800, total: 1000 });
    // guest and guest_nice are already inside user and nice: 50% guest work, 50% idle is 50% busy.
    const guestHeavy = parseProcStat("cpu  500 0 0 500 0 0 0 0 500 0\n");
    expect(cpuPercentBetween({ idle: 0, total: 0 }, guestHeavy)).toBe(50);
    expect(() => parseProcStat("intr 1\n")).toThrow(RangeError);
    expect(() => parseProcStat("cpu  a b c d\n")).toThrow(RangeError);
  });

  it("computes CPU use only from a positive delta", () => {
    expect(cpuPercentBetween({ idle: 800, total: 1000 }, { idle: 1200, total: 2000 })).toBe(60);
    expect(cpuPercentBetween({ idle: 800, total: 1000 }, { idle: 800, total: 1000 })).toBeNull();
  });

  it("parses load and total memory", () => {
    expect(parseLoad1("0.52 0.40 0.30 1/200 1234\n")).toBe(0.52);
    expect(parseMemTotalMiB("MemTotal:       131072000 kB\nMemFree: 1 kB\n")).toBe(128000);
    expect(() => parseMemTotalMiB("MemFree: 1 kB\n")).toThrow(RangeError);
  });
});

describe("host metrics reader", () => {
  it("reports null CPU on the first read and the delta afterwards", async () => {
    const stats = ["cpu  100 0 100 700 100 0 0 0\n", "cpu  500 0 300 1100 100 0 0 0\n"];
    const read = vi.fn(async (path: string) => {
      if (path === "/proc/stat") return stats.shift()!;
      if (path === "/proc/loadavg") return "1.5 1 1 1/1 1\n";
      return "MemTotal: 2048 kB\n";
    });
    const reader = createHostMetricsReader({ read, log: () => {} });
    expect(await reader.read(AbortSignal.timeout(1000))).toEqual({ cpuPercent: null, load1: 1.5, memTotalMiB: 2 });
    expect((await reader.read(AbortSignal.timeout(1000))).cpuPercent).toBe(60);
  });

  it("degrades a failing field to null without failing the others", async () => {
    const log = vi.fn();
    const reader = createHostMetricsReader({
      read: async (path) => { if (path === "/proc/loadavg") throw new Error("EACCES"); return path === "/proc/stat" ? "cpu  1 1 1 1\n" : "MemTotal: 1024 kB\n"; },
      log,
    });
    expect(await reader.read(AbortSignal.timeout(1000))).toEqual({ cpuPercent: null, load1: null, memTotalMiB: 1 });
    expect(log).toHaveBeenCalledWith("metrics.host_read_failed", expect.objectContaining({ field: "load" }));
  });
});
