// Detects: limit screens re-read without bound, a limit reported while the agent is
// still working (mid-turn), and an episode id that changes while the same limit screen
// stays (the pool would decide twice) or survives after the screen cleared.
import { describe, expect, it, vi } from "vitest";
import { createAgentLimitWatch } from "../../packages/terminal-runtime/src/agent-detection/limit-watch.js";

const LIMIT = "  ⎿  You've hit your 5-hour limit · resets 1:50pm (Europe/Berlin)\n\n╭────╮\n│ > │\n╰────╯";
const NOW = Date.UTC(2026, 11, 10, 10, 30);

function harness(screens: Record<string, string>) {
  let now = NOW;
  const read = vi.fn(async (address: string) => screens[address] ?? "");
  const watch = createAgentLimitWatch({ read, now: () => now, minIntervalMs: 10_000, maxReadsPerPass: 2 });
  return { watch, read, screens, advance: (ms: number) => { now += ms; } };
}

describe("agent limit watch", () => {
  it("reads only stopped claude/codex agents, and reports the limit with a stable episode id", async () => {
    const h = harness({ t1: LIMIT, t2: LIMIT, t3: LIMIT });
    const first = await h.watch.observe([
      { address: "t1", agent: "claude", working: false },
      { address: "t2", agent: "claude", working: true },
      { address: "t3", agent: "pi", working: false },
    ]);
    expect(h.read.mock.calls.map(([address]) => address)).toEqual(["t1"]);
    const episode = first.get("t1");
    expect(episode).toMatchObject({ agent: "claude", window: "5h", resetsAt: "2026-12-10T12:50:00.000Z" });
    expect(episode!.episodeId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(first.has("t2")).toBe(false);

    h.advance(10_000);
    const again = await h.watch.observe([{ address: "t1", agent: "claude", working: false }]);
    expect(again.get("t1")!.episodeId).toBe(episode!.episodeId);
  });

  it("reads each terminal at most once per interval, caps reads per pass, and keeps the last verdict between reads", async () => {
    const h = harness({ t1: LIMIT, t2: LIMIT, t3: LIMIT });
    const candidates = ["t1", "t2", "t3"].map((address) => ({ address, agent: "claude", working: false }));
    await h.watch.observe(candidates);
    expect(h.read).toHaveBeenCalledTimes(2);
    const between = await h.watch.observe(candidates);
    expect(h.read).toHaveBeenCalledTimes(3);
    expect([...between.keys()].sort()).toEqual(["t1", "t2", "t3"]);
  });

  it("ends the episode when the screen clears or the agent works again; a later limit is a new episode", async () => {
    const h = harness({ t1: LIMIT });
    const first = (await h.watch.observe([{ address: "t1", agent: "claude", working: false }])).get("t1")!;
    expect((await h.watch.observe([{ address: "t1", agent: "claude", working: true }])).has("t1")).toBe(false);
    h.advance(10_000);
    h.screens.t1 = "● all done\n╭────╮\n│ > │\n╰────╯";
    expect((await h.watch.observe([{ address: "t1", agent: "claude", working: false }])).has("t1")).toBe(false);
    h.advance(24 * 3600_000);
    h.screens.t1 = LIMIT;
    const later = (await h.watch.observe([{ address: "t1", agent: "claude", working: false }])).get("t1")!;
    expect(later.episodeId).not.toBe(first.episodeId);
  });

  it("forgets terminals that left and survives a failed read", async () => {
    const h = harness({ t1: LIMIT });
    h.read.mockRejectedValueOnce(new Error("gone"));
    expect((await h.watch.observe([{ address: "t1", agent: "claude", working: false }])).size).toBe(0);
    h.advance(10_000);
    expect((await h.watch.observe([{ address: "t1", agent: "claude", working: false }])).size).toBe(1);
    expect(h.watch.tracked()).toBe(1);
    await h.watch.observe([]);
    expect(h.watch.tracked()).toBe(0);
  });
});
