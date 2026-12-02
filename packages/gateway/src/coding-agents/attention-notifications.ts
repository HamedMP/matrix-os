import {
  CodingAgentAttentionNotificationKindSchema,
  ThreadIdSchema,
  type AgentThreadEvent,
  type CodingAgentAttentionNotificationKind,
} from "@matrix-os/contracts";
import type { ChannelReply } from "../channels/types.js";
import { logCodingAgentWarning } from "./diagnostics.js";
import type { CodingAgentThreadStore } from "./thread-store.js";

const PUSH_CHAT_ID = "coding-agents";
const DEFAULT_DEDUPE_WINDOW_MS = 2 * 60 * 1000;
const DEFAULT_MAX_DEDUPE_ENTRIES = 512;

export interface CodingAgentAttentionNotificationSender {
  send(reply: ChannelReply): Promise<void>;
}

export interface CodingAgentAttentionNotificationPreferences {
  isAttentionPushEnabled(input: {
    ownerId: string;
    threadId: string;
    kind: CodingAgentAttentionNotificationKind;
  }): boolean | Promise<boolean>;
}

export interface CodingAgentAttentionNotificationsOptions {
  /** A6 owns canonical approval/input pushes; terminal notifications stay on this bridge. */
  isCanonicalThread?: (ownerId: string, threadId: string) => Promise<boolean>;
  enabled?: () => boolean;
  reserve?: (ownerId: string, event: AgentThreadEvent) => Promise<boolean>;
  threads: CodingAgentThreadStore;
  send: (reply: ChannelReply) => Promise<void>;
  preferences?: CodingAgentAttentionNotificationPreferences;
  now?: () => number;
  dedupeWindowMs?: number;
  maxDedupeEntries?: number;
}

function notificationKindFor(events: AgentThreadEvent[]): CodingAgentAttentionNotificationKind | null {
  for (const event of events) {
    if (event.type === "approval.requested") return CodingAgentAttentionNotificationKindSchema.parse("approval");
    if (event.type === "user_input.requested") return CodingAgentAttentionNotificationKindSchema.parse("input");
    if (event.type === "thread.error") return CodingAgentAttentionNotificationKindSchema.parse("failed");
    if (event.type === "thread.completed" && event.outcome === "failed") {
      return CodingAgentAttentionNotificationKindSchema.parse("failed");
    }
    if (event.type === "thread.completed" && event.outcome === "completed") {
      return CodingAgentAttentionNotificationKindSchema.parse("completed");
    }
  }
  return null;
}

function bodyFor(kind: CodingAgentAttentionNotificationKind): string {
  if (kind === "approval") return "Agent needs approval.";
  if (kind === "input") return "Agent needs input.";
  if (kind === "completed") return "Agent run completed.";
  return "Agent run needs attention.";
}

export function buildCodingAgentAttentionNotification(input: {
  ownerId: string;
  threadId: string;
  events: AgentThreadEvent[];
}): ChannelReply | null {
  const parsedThreadId = ThreadIdSchema.safeParse(input.threadId);
  if (!parsedThreadId.success) return null;

  const kind = notificationKindFor(input.events);
  if (!kind) return null;

  return {
    channelId: "push",
    chatId: PUSH_CHAT_ID,
    ownerId: input.ownerId,
    text: bodyFor(kind),
    metadata: {
      category: "agent",
      threadId: parsedThreadId.data,
    },
  };
}

export function registerCodingAgentAttentionNotifications(options: CodingAgentAttentionNotificationsOptions): { dispose(): void } {
  let disposed = false;
  const seenAtByKey = new Map<string, number>();
  const now = options.now ?? (() => Date.now());
  const dedupeWindowMs = Math.max(1_000, Math.min(options.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS, 10 * 60 * 1000));
  const maxDedupeEntries = Math.max(16, Math.min(options.maxDedupeEntries ?? DEFAULT_MAX_DEDUPE_ENTRIES, 2_048));

  function sweepExpired(currentTime: number): void {
    for (const [key, seenAt] of seenAtByKey) {
      if (currentTime - seenAt > dedupeWindowMs) {
        seenAtByKey.delete(key);
      }
    }
  }

  function remember(key: string, currentTime: number): boolean {
    sweepExpired(currentTime);
    const previous = seenAtByKey.get(key);
    if (previous !== undefined && currentTime - previous <= dedupeWindowMs) {
      return false;
    }
    while (seenAtByKey.size >= maxDedupeEntries) {
      const oldestKey = seenAtByKey.keys().next().value;
      if (!oldestKey) break;
      seenAtByKey.delete(oldestKey);
    }
    seenAtByKey.set(key, currentTime);
    return true;
  }

  const subscription = options.threads.registerEventSink(({ ownerId, threadId, events }) => {
    if (disposed || options.enabled?.() === false || !notificationKindFor(events)) return;
    function notify(eligibleEvents: AgentThreadEvent[]): void {
      const kind = notificationKindFor(eligibleEvents);
      if (!kind) return;
      const notification = buildCodingAgentAttentionNotification({ ownerId, threadId, events: eligibleEvents });
      if (!notification) return;
      const safeNotification = notification;
      const dedupeKey = `${ownerId}:${threadId}:${kind}`;

      async function sendIfEligible(): Promise<void> {
        if (disposed || options.enabled?.() === false) return;
        if (!remember(dedupeKey, now())) return;
        const event = eligibleEvents.find(event => notificationKindFor([event]) === kind);
        if (event && options.reserve && !await options.reserve(ownerId, event)) return;
        if (!disposed) await options.send(safeNotification);
      }

      if (options.preferences) {
        void Promise.resolve(options.preferences.isAttentionPushEnabled({ ownerId, threadId, kind }))
          .then((enabled) => {
            if (!enabled) return;
            return sendIfEligible();
          })
          .catch((err: unknown) => {
            logCodingAgentWarning("attention notification preference check failed", err);
          });
        return;
      }

      void sendIfEligible().catch((err: unknown) => logCodingAgentWarning("attention notification failed", err));
    }

    if (options.isCanonicalThread) {
      void options.isCanonicalThread(ownerId, threadId).then(canonical => {
        // Select the legacy kind only after removing events owned by the router.
        notify(canonical ? events.filter(
          event => event.type !== "approval.requested" && event.type !== "user_input.requested") : events);
      }).catch((err: unknown) => logCodingAgentWarning("canonical notification ownership check failed", err));
      return;
    }
    notify(events);
  });
  return {
    dispose() {
      disposed = true;
      seenAtByKey.clear();
      subscription.dispose();
    },
  };
}
