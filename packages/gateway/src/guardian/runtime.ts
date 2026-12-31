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
  /**
   * Sets the mute on this computer and on the owner's account together. If the
   * platform does not save it, the local change is undone and this throws
   * GuardianMuteNotSavedError, so no surface reports a mute that other
   * computers would not see. Without a platform (self-hosted) it is local only.
   */
  setMuted(muted: boolean): Promise<void>;
  onChatEvent: ChatOutboxSink;
}

/**
 * How long a mute change may take from arrival, queue wait included. Below the
 * clients' 10 s request timeout, so a client never gives up on a change that
 * then saves.
 */
export const GUARDIAN_MUTE_DEADLINE_MS = 8_000;
/** A change with less than this left is refused before it writes anything. */
const MUTE_MIN_REMAINING_MS = 1_000;

export class GuardianMuteNotSavedError extends Error {
  constructor() {
    super("Guardian mute was not saved to the account");
    this.name = "GuardianMuteNotSavedError";
  }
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

  let muteQueue: Promise<unknown> = Promise.resolve();
  async function applyMute(muted: boolean, deadline: number): Promise<void> {
    if (deadline - now().getTime() < MUTE_MIN_REMAINING_MS) {
      warn("mute expired in queue", "DeadlineExceeded");
      throw new GuardianMuteNotSavedError();
    }
    const previous = (await state.snapshot(now())).muted;
    await state.setMuted(muted);
    if (!platform) {
      warn("mute not forwarded", "PlatformUnconfigured");
      return;
    }
    let failure: string;
    try {
      const ok = await platform.post("/internal/guardian/mute", {
        handle: platform.handle, clerkUserId: platform.clerkUserId, muted,
      }, { timeoutMs: Math.max(1, deadline - now().getTime()) });
      if (ok) return;
      failure = "PlatformRejected";
      warn("mute forward rejected", failure);
    } catch (error: unknown) {
      failure = error instanceof Error ? error.name : "UnknownError";
      warn("mute forward failed", failure);
    }
    if (previous !== muted) await state.restoreMuted(muted, previous);
    throw new GuardianMuteNotSavedError();
  }

  return {
    ownerIds,
    deliver: (message) => appendGuardianTip({ chats: options.chatRepository, state, ownerId, message, now: now() }),
    snapshot: () => state.snapshot(now()),
    setMuted(muted) {
      // One change at a time, in arrival order: a failed change rolls back only
      // its own write, never a later one that saved. One gateway per computer,
      // so an in-process queue covers every caller. Each change has a deadline
      // from arrival, so queued work never outlives the client's request.
      const deadline = now().getTime() + GUARDIAN_MUTE_DEADLINE_MS;
      const run = muteQueue.then(() => applyMute(muted, deadline));
      // The caller handles run's error (already logged); the queue only waits for it.
      muteQueue = Promise.allSettled([run]);
      return run;
    },
    onChatEvent: milestone.onChatEvent,
  };
}
