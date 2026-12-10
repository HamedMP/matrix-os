// Detects: a terminal agent's limit screen never reaching the account pool, the pool
// deciding twice for one episode, a screen observation claiming an account or model it
// cannot attest, and a sessionRef that could collide with chat runs (WS-15/WS-5).
import { describe, expect, it, vi } from "vitest";
import type { TerminalAgentWireFacts } from "@matrix-os/contracts/terminal-agent-status";
import { HarnessLimitSignalSchema } from "@matrix-os/contracts/ai-accounts";
import { createTerminalLimitProducer } from "../../packages/gateway/src/terminal-agent/limit-producer.js";

const KEY = "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const EPISODE = "0f8c2f6e-3b1a-4c55-9d2e-1a2b3c4d5e6f";
const limited = (episodeId = EPISODE): TerminalAgentWireFacts => ({
  observedAtMs: 1_796_900_000_000,
  limit: {
    agent: "claude", window: "week", resetsAt: "2026-12-15T01:00:00.000Z",
    line: "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)", episodeId, observedAtMs: 1_796_900_000_000,
  },
});

function harness(initial: Map<string, TerminalAgentWireFacts>) {
  let entries = initial;
  let fresh = true;
  const onLimitSignal = vi.fn(async () => ({}) as never);
  let switcher: { onLimitSignal: typeof onLimitSignal } | null = { onLimitSignal };
  const producer = createTerminalLimitProducer({
    facts: async () => ({ entries, fresh }),
    switcher: () => switcher,
  });
  return {
    producer, onLimitSignal,
    set: (next: Map<string, TerminalAgentWireFacts>) => { entries = next; },
    setFresh: (next: boolean) => { fresh = next; },
    dropSwitcher: () => { switcher = null; },
    restoreSwitcher: () => { switcher = { onLimitSignal }; },
  };
}

describe("terminal limit producer", () => {
  it("emits one screen observation per episode with the agreed shape", async () => {
    const h = harness(new Map([[KEY, limited()], ["tws_x:tt_quiet", { observedAtMs: 1 }]]));
    await h.producer.tick();
    await h.producer.tick();
    expect(h.onLimitSignal).toHaveBeenCalledTimes(1);
    const [signal] = h.onLimitSignal.mock.calls[0] as unknown as [unknown];
    expect(HarnessLimitSignalSchema.parse(signal)).toEqual({
      sessionRef: `terminal:${KEY}`,
      harness: "claude",
      memberId: null,
      limitEventId: EPISODE,
      window: "week",
      resetsAt: "2026-12-15T01:00:00.000Z",
      model: "unknown",
      observedAt: new Date(1_796_900_000_000).toISOString(),
    });
    // Called with the signal only: no resume executor from a screen.
    expect(h.onLimitSignal.mock.calls[0]).toHaveLength(1);
  });

  it("emits again for a new episode, and after the screen cleared and came back", async () => {
    const h = harness(new Map([[KEY, limited()]]));
    await h.producer.tick();
    h.set(new Map([[KEY, { observedAtMs: 2 }]]));
    await h.producer.tick();
    h.set(new Map([[KEY, limited("1f8c2f6e-3b1a-4c55-9d2e-1a2b3c4d5e6f")]]));
    await h.producer.tick();
    expect(h.onLimitSignal.mock.calls.map((call) => (call as unknown as [{ limitEventId: string }])[0].limitEventId))
      .toEqual([EPISODE, "1f8c2f6e-3b1a-4c55-9d2e-1a2b3c4d5e6f"]);
  });

  it("retries an episode the pool could not take, and waits while the pool module is absent", async () => {
    const h = harness(new Map([[KEY, limited()]]));
    h.dropSwitcher();
    await h.producer.tick();
    h.restoreSwitcher();
    h.onLimitSignal.mockRejectedValueOnce(new Error("account pool unavailable"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await h.producer.tick();
    await h.producer.tick();
    expect(h.onLimitSignal).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("account pool unavailable");
    warn.mockRestore();
  });

  it("never delivers from a stale facts cache; the same episode goes out once facts are fresh", async () => {
    const h = harness(new Map([[KEY, limited()]]));
    h.setFresh(false);
    await h.producer.tick();
    expect(h.onLimitSignal).not.toHaveBeenCalled();
    // A stale read with no limit must not end the episode either.
    h.set(new Map([[KEY, { observedAtMs: 3 }]]));
    await h.producer.tick();
    h.set(new Map([[KEY, limited()]]));
    h.setFresh(true);
    await h.producer.tick();
    await h.producer.tick();
    expect(h.onLimitSignal).toHaveBeenCalledTimes(1);
    expect((h.onLimitSignal.mock.calls[0] as unknown as [{ limitEventId: string }])[0].limitEventId).toBe(EPISODE);
  });

  it("ignores keys that are not terminal refs", async () => {
    const h = harness(new Map([["../etc:passwd", limited()]]));
    await h.producer.tick();
    expect(h.onLimitSignal).not.toHaveBeenCalled();
  });
});
