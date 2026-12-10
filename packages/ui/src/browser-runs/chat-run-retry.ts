import type { BrowserRun } from "@matrix-os/contracts/browser-runs";

/**
 * Figma 84.7: Retry on a failed or timed-out run re-runs the Chat turn that started it, through the Chat's own
 * retry. A run no Chat turn started (the rabbit's) has nothing to re-run; a refused or failed retry is logged.
 * Undefined when the Chat has no retry, so the card hides Retry.
 */
export function chatRunRetry(retryTurn: ((turnId: string) => Promise<boolean>) | undefined): ((run: BrowserRun) => void) | undefined {
  if (!retryTurn) return undefined;
  return (run) => {
    if (run.actor.kind !== "chat_agent") return;
    void retryTurn(run.actor.turnId).then(
      (admitted) => { if (!admitted) console.warn("[browser] Retry didn't start:", "RetryUnavailable"); },
      (error: unknown) => { console.warn("[browser] Retry didn't start:", error instanceof Error ? error.name : "UnknownError"); },
    );
  };
}
