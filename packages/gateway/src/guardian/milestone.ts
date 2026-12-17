import type { ChatOutboxSink } from "../chat/outbox-delivery.js";
import type { GuardianLocalState } from "./local-state.js";
import type { GuardianPlatformClient } from "./platform.js";

/**
 * Reports the owner's first successful chat run to the platform once
 * (`first_chat_ok`). A run counts only when it completed with a committed
 * assistant reply, checked in the owner database, not from the event alone. The local flag is set only after a 2xx answer, so a
 * failed report is retried on the next completed run. Reporting never blocks
 * or fails the run: the sink only starts a background attempt.
 */
export function createGuardianMilestoneReporter(options: {
  ownerId: string;
  state: Pick<GuardianLocalState, "isFirstChatReported" | "markFirstChatReported">;
  platform: GuardianPlatformClient | null;
  /** True only for a completed run with a committed assistant reply in the owner's personal chat. */
  isSuccessfulRun: (chatId: string, runId: string) => Promise<boolean>;
  now?: () => Date;
  warn?: (message: string, errorName: string) => void;
}) {
  const now = options.now ?? (() => new Date());
  const warn = options.warn ?? ((message, errorName) => console.warn(`[guardian] ${message}`, errorName));
  let reported = false;
  let inFlight: Promise<void> | undefined;
  // The latest run that completed while a report was in flight; tried next if that report fails.
  let pending: { chatId: string; runId: string } | undefined;

  async function report(platform: GuardianPlatformClient, chatId: string, runId: string): Promise<void> {
    if (await options.state.isFirstChatReported()) {
      reported = true;
      return;
    }
    if (!await options.isSuccessfulRun(chatId, runId)) return;
    const ok = await platform.post("/internal/guardian/milestone", {
      handle: platform.handle, clerkUserId: platform.clerkUserId, milestone: "first_chat_ok", at: now().toISOString(),
    });
    if (!ok) {
      warn("first chat milestone rejected", "PlatformRejected");
      return;
    }
    await options.state.markFirstChatReported();
    reported = true;
  }

  function onRunCompleted(chatId: string, runId: string): void {
    const platform = options.platform;
    if (!platform || reported) return;
    if (inFlight) {
      pending = { chatId, runId };
      return;
    }
    inFlight = report(platform, chatId, runId)
      .catch((error: unknown) => warn("first chat milestone failed", error instanceof Error ? error.name : "UnknownError"))
      .finally(() => {
        inFlight = undefined;
        const next = pending;
        pending = undefined;
        if (next) onRunCompleted(next.chatId, next.runId);
      });
  }

  const onChatEvent: ChatOutboxSink = ({ owner, event }) => {
    const runId = event.payload.runId;
    if (owner.type !== "personal" || owner.ownerId !== options.ownerId || event.eventType !== "run.completed"
      || typeof runId !== "string" || runId.length > 160) return;
    onRunCompleted(event.chatId, runId);
  };

  return {
    onChatEvent,
    /** Resolves when the current attempt, if any, settles (a queued retry may follow). For shutdown and tests. */
    settled: (): Promise<void> => inFlight ?? Promise.resolve(),
  };
}
