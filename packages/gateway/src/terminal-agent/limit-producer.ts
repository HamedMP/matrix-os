import type { HarnessLimitSignal } from "@matrix-os/contracts/ai-accounts";
import type { TerminalAgentWireFacts } from "@matrix-os/contracts/terminal-agent-status";

/**
 * Terminal agents' limit screens into the account pool (spec 2772 limit producer,
 * spec 2792 LC-19; shape agreed with WS-15 and WS-5, 2026-12-10).
 *
 * A screen only suggests a limit: it cannot attest the owner account, conversation or
 * model, nor that the agent paused. So the signal is an observation: memberId null,
 * model "unknown", and no resume executor. One signal per episode; a failed hand-off
 * is retried on the next tick.
 */
export interface TerminalLimitSwitcher {
  onLimitSignal(signal: HarnessLimitSignal): Promise<unknown>;
}

const TERMINAL_KEY = /^tws_[A-Za-z0-9]{1,64}:tt_[A-Za-z0-9]{1,64}$/;
const MAX_TRACKED = 1_024;

export function createTerminalLimitProducer(options: {
  facts: () => Promise<{ entries: ReadonlyMap<string, TerminalAgentWireFacts>; fresh: boolean }>;
  /** The pool's intake; null while the lifecycle module is absent or still starting. */
  switcher: () => TerminalLimitSwitcher | null;
}) {
  /** Terminal key → the episode the pool already took. Insertion order is age. */
  const delivered = new Map<string, string>();

  async function tick(): Promise<void> {
    const { entries, fresh } = await options.facts();
    // Stale facts are the last the runtime gave: they may show a limit that already
    // cleared, or miss one. Neither delivers nor ends an episode (WS-15 review).
    if (!fresh) return;
    for (const [key, facts] of entries) {
      if (!TERMINAL_KEY.test(key)) continue;
      const limit = facts.limit;
      if (!limit) {
        // The screen cleared: a later limit on this terminal is news again.
        delivered.delete(key);
        continue;
      }
      if (delivered.get(key) === limit.episodeId) continue;
      const switcher = options.switcher();
      if (!switcher) return;
      const signal: HarnessLimitSignal = {
        sessionRef: `terminal:${key}`,
        harness: limit.agent,
        memberId: null,
        limitEventId: limit.episodeId,
        window: limit.window,
        resetsAt: limit.resetsAt,
        model: "unknown",
        observedAt: new Date(limit.observedAtMs).toISOString(),
      };
      try {
        await switcher.onLimitSignal(signal);
      } catch (error: unknown) {
        // Retried next tick; the pool's message can name stores, so log the kind only.
        console.warn("[terminal-agent] limit signal not taken", error instanceof Error ? error.name : "unknown_error");
        continue;
      }
      delivered.delete(key);
      delivered.set(key, limit.episodeId);
      if (delivered.size > MAX_TRACKED) delivered.delete(delivered.keys().next().value!);
    }
  }

  return { tick };
}
