import type { BoardEvent } from "@matrix-os/contracts/message-board";
import { parseJsonArray } from "./rows.js";
import type { MessageBoardService } from "./service.js";
import type { BoardNotification, BoardNotifier } from "./watchers.js";

const MAX_REMEMBERED = 1_000;
const MAX_RETRYING = 50;
const RETRY_DELAYS_MS = [5_000, 30_000];

export interface BoardNotifierOptions {
  /** The owner's notification settings: false (phone set to never) drops the alert. */
  allowed?: () => Promise<boolean>;
  /** Waits before each retry of a failed push; at most this many retries. */
  retryDelaysMs?: readonly number[];
}

/**
 * Drops repeats of a dedupe key (at most 1,000 remembered, oldest out), skips
 * alerts the owner turned off, and retries a failed push a bounded number of
 * times (at most 50 alerts waiting to retry at once).
 */
export function createDedupingNotifier(send: (notification: BoardNotification) => void | Promise<void>, options: BoardNotifierOptions = {}): BoardNotifier {
  const seen = new Set<string>();
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  let retrying = 0;
  const attempt = async (notification: BoardNotification, tries: number): Promise<void> => {
    try {
      if (options.allowed && !(await options.allowed())) return;
      await send(notification);
    } catch (error: unknown) {
      console.warn("[message-board] notification failed:", error instanceof Error ? error.name : "UnknownError");
      const delay = delays[tries];
      if (delay === undefined || retrying >= MAX_RETRYING) return;
      retrying += 1;
      const timer = setTimeout(() => {
        retrying -= 1;
        void attempt(notification, tries + 1);
      }, delay);
      timer.unref?.();
    }
  };
  return {
    notify(notification) {
      if (seen.has(notification.dedupeKey)) return;
      seen.add(notification.dedupeKey);
      while (seen.size > MAX_REMEMBERED) {
        const oldest = seen.values().next().value;
        if (oldest === undefined) break;
        seen.delete(oldest);
      }
      void attempt(notification, 0);
    },
  };
}

/**
 * Board notification sources (spec 2700 section 10): the owner is told when a
 * post mentions them and when a task they created is blocked for a person.
 */
export async function notifyFromBoardEvents(
  board: MessageBoardService,
  notifier: BoardNotifier,
  ownerId: string,
  ownerHandles: readonly string[],
  events: readonly BoardEvent[],
): Promise<void> {
  const owner = `user:${ownerId}`;
  for (const event of events) {
    if (event.actor.id === owner || !event.messageId) continue;
    if (event.type === "message.posted" && ownerHandles.length > 0) {
      const row = await board.db.selectFrom("board_messages").select("mentions").where("id", "=", event.messageId).executeTakeFirst();
      const mentions = row ? parseJsonArray(row.mentions) : [];
      if (mentions.some((handle) => ownerHandles.includes(handle))) {
        notifier.notify({
          ownerId, dedupeKey: `board:${event.messageId}:mention:${ownerId}`,
          title: `Mentioned in #${event.channel ?? "board"}`, body: `${event.actor.profile ?? event.actor.name} mentioned you on the message board.`,
        });
      }
    }
    if (event.type === "task.blocked") {
      const task = await board.db.selectFrom("board_tasks").select(["owner_actor", "claim_epoch"]).where("root_id", "=", event.messageId).executeTakeFirst();
      if (task?.owner_actor !== owner) continue;
      notifier.notify({
        ownerId, dedupeKey: `board:${event.messageId}:blocked:${task.claim_epoch}`,
        title: "A board task needs you", body: `${event.actor.profile ?? event.actor.name} blocked a task in #${event.channel ?? "board"}.`,
      });
    }
  }
}
