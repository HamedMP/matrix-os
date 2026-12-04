import type { Kysely } from "kysely";
import type { GuardianVpsMessage } from "@matrix-os/contracts/onboarding-guardian";
import type { ChatOutboxSink } from "../chat/outbox-delivery.js";
import type { ChatRepository } from "../chat/repository.js";
import { createCanonicalRunSource } from "../notifications/run-source.js";
import type { NotificationDatabase } from "../notifications/schema.js";
import { createGuardianLocalState, type GuardianLocalSnapshot, type GuardianLocalStateDatabase } from "./local-state.js";
import { createGuardianMilestoneReporter } from "./milestone.js";
import { createGuardianPlatformClient } from "./platform.js";
import { appendGuardianTip, type GuardianDeliveryResult } from "./thread.js";

/** The gateway side of the Onboarding Guardian (spec 2711), built once the owner database is ready. */
export interface GuardianRuntime {
  /** Principal IDs that may act as this computer's owner. */
  ownerIds: ReadonlySet<string>;
  deliver(message: GuardianVpsMessage): Promise<GuardianDeliveryResult>;
  snapshot(): Promise<GuardianLocalSnapshot>;
  /** Sets the local mute, then tells the platform; the local mute holds if that fails. */
  setMuted(muted: boolean): Promise<void>;
  onChatEvent: ChatOutboxSink;
}

export function createGuardianRuntime(options: {
  chatRepository: Pick<ChatRepository, "withServerMessageAppend">;
  db: Kysely<GuardianLocalStateDatabase>;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  warn?: (message: string, errorName: string) => void;
}): GuardianRuntime | null {
  const env = options.env ?? process.env;
  // Same owner identity as canonical notifications and personal chats.
  const ownerId = env.MATRIX_USER_ID || env.MATRIX_CLERK_USER_ID;
  if (!ownerId) return null;
  const now = options.now ?? (() => new Date());
  const warn = options.warn ?? ((message, errorName) => console.warn(`[guardian] ${message}`, errorName));
  const state = createGuardianLocalState(options.db, ownerId);
  const platform = createGuardianPlatformClient(env, options.fetchImpl);
  // The reply-finished predicate: completed, with a committed assistant reply, in an active personal chat.
  const runSource = createCanonicalRunSource(options.db as unknown as Kysely<NotificationDatabase>, ownerId);
  const isSuccessfulRun = async (chatId: string, runId: string) => Boolean(await runSource(chatId, runId, "reply_finished"));
  const milestone = createGuardianMilestoneReporter({ ownerId, state, platform, isSuccessfulRun, now, warn });
  const ownerIds = new Set([env.MATRIX_USER_ID, env.MATRIX_CLERK_USER_ID].filter((id): id is string => Boolean(id)));

  return {
    ownerIds,
    deliver: (message) => appendGuardianTip({ chats: options.chatRepository, state, ownerId, message, now: now() }),
    snapshot: () => state.snapshot(now()),
    async setMuted(muted) {
      await state.setMuted(muted);
      if (!platform) {
        warn("mute not forwarded", "PlatformUnconfigured");
        return;
      }
      try {
        const ok = await platform.post("/internal/guardian/mute", {
          handle: platform.handle, clerkUserId: platform.clerkUserId, muted,
        });
        if (!ok) warn("mute forward rejected", "PlatformRejected");
      } catch (error: unknown) {
        warn("mute forward failed", error instanceof Error ? error.name : "UnknownError");
      }
    },
    onChatEvent: milestone.onChatEvent,
  };
}
