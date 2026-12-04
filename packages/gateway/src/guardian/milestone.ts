import type { ChatOutboxSink } from "../chat/outbox-delivery.js";
import type { GuardianLocalState } from "./local-state.js";
import type { GuardianPlatformClient } from "./platform.js";

/**
 * Reports the owner's first successful chat run to the platform once
 * (`first_chat_ok`). The local flag is set only after a 2xx answer, so a
 * failed report is retried on the next completed run. Reporting never blocks
 * or fails the run: the sink only starts a background attempt.
 */
export function createGuardianMilestoneReporter(options: {
  ownerId: string;
  state: Pick<GuardianLocalState, "isFirstChatReported" | "markFirstChatReported">;
  platform: GuardianPlatformClient | null;
  now?: () => Date;
  warn?: (message: string, errorName: string) => void;
}) {
  const now = options.now ?? (() => new Date());
  const warn = options.warn ?? ((message, errorName) => console.warn(`[guardian] ${message}`, errorName));
  let reported = false;
  let inFlight: Promise<void> | undefined;

  async function report(platform: GuardianPlatformClient): Promise<void> {
    if (await options.state.isFirstChatReported()) {
      reported = true;
      return;
    }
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

  function onRunCompleted(): void {
    const platform = options.platform;
    if (!platform || reported || inFlight) return;
    inFlight = report(platform)
      .catch((error: unknown) => warn("first chat milestone failed", error instanceof Error ? error.name : "UnknownError"))
      .finally(() => { inFlight = undefined; });
  }

  const onChatEvent: ChatOutboxSink = ({ owner, event }) => {
    if (owner.type === "personal" && owner.ownerId === options.ownerId && event.eventType === "run.completed") onRunCompleted();
  };

  return {
    onChatEvent,
    /** Resolves when the current attempt, if any, settles. For shutdown and tests. */
    settled: (): Promise<void> => inFlight ?? Promise.resolve(),
  };
}
