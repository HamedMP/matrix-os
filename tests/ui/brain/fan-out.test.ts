import { describe, expect, it, vi } from "vitest";
import type { BrainSearchResponse } from "@matrix-os/contracts/brain";
import { createBrainFanOut, type BrainComputer } from "../../../packages/ui/src/brain/fan-out.js";

const at = "2026-12-08T09:00:00.000Z";
function response(computerName: string, titles: string[]): BrainSearchResponse {
  return {
    query: "plan",
    groups: titles.length === 0 ? [] : [{ type: "note", total: titles.length, results: titles.map((title, i) => ({
      id: `${computerName}-${i}`, type: "note", title, path: `Inbox/${title}.md`, snippet: { text: title, highlights: [] },
      occurredAt: at, source: { kind: "note", label: "Notes", computerName },
    })) }],
    searched: { note: 10 },
    unavailable: [],
    durationMs: 5,
  };
}
const computer = (id: string, name: string, run: BrainComputer["search"]): BrainComputer => ({ id, name, search: run });

describe("multi-computer search fan-out (7A-L6)", () => {
  it("merges results per type with true counts and marks every computer searched", async () => {
    const fan = createBrainFanOut({ computers: () => [
      computer("a", "This Mac", async () => response("This Mac", ["Plan A"])),
      computer("b", "Office PC", async () => response("Office PC", ["Plan B", "Plan C"])),
    ] });
    const result = await fan.search("plan", 10);
    expect(result.response.groups[0]).toMatchObject({ type: "note", total: 3 });
    expect(result.response.groups[0]!.results.map((r) => r.source.computerName).sort()).toEqual(["Office PC", "Office PC", "This Mac"]);
    expect(result.response.searched).toEqual({ note: 20 });
    expect(result.computers).toEqual([
      { id: "a", name: "This Mac", status: "searched", matches: 1 },
      { id: "b", name: "Office PC", status: "searched", matches: 2 },
    ]);
    expect(result.allSearched).toBe(true);
  });

  it("gives each computer 800 ms; a slow or offline one gets a chip and the result never says all searched", async () => {
    vi.useFakeTimers();
    try {
      const fan = createBrainFanOut({ computers: () => [
        computer("a", "This Mac", async () => response("This Mac", ["Plan A"])),
        computer("b", "Slow box", (_q, _l, signal) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(new Error("aborted"))); })),
        computer("c", "Laptop", async () => { throw new TypeError("fetch failed"); }),
      ] });
      const pending = fan.search("plan", 10);
      await vi.advanceTimersByTimeAsync(800);
      const result = await pending;
      expect(result.computers.map((c) => [c.name, c.status])).toEqual([["This Mac", "searched"], ["Slow box", "timed_out"], ["Laptop", "offline"]]);
      expect(result.allSearched).toBe(false);
      expect(result.response.groups[0]!.total).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks at most 8 computers and reports the rest as not searched", async () => {
    const calls: string[] = [];
    const fan = createBrainFanOut({ computers: () => Array.from({ length: 11 }, (_, i) => computer(`c${i}`, `C${i}`, async () => { calls.push(`c${i}`); return response(`C${i}`, []); })) });
    const result = await fan.search("plan", 5);
    expect(calls).toHaveLength(8);
    expect(result.computers.filter((c) => c.status === "skipped")).toHaveLength(3);
    expect(result.allSearched).toBe(false);
  });

  it("caches answers per computer set and query, bounded at 256 entries", async () => {
    let calls = 0;
    const fan = createBrainFanOut({ computers: () => [computer("a", "This Mac", async () => { calls++; return response("This Mac", []); })] });
    await fan.search("plan", 10);
    await fan.search("plan", 10);
    expect(calls).toBe(1);
    for (let i = 0; i < 300; i++) await fan.search(`q${i}`, 10);
    expect(fan.cacheSize()).toBe(256);
    await fan.search("plan", 10);
    expect(calls).toBe(302); // "plan" was evicted (least recently used)
  });
});
