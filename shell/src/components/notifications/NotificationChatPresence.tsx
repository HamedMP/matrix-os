"use client";

import { createContext, use, useLayoutEffect } from "react";
import { CanonicalChatIdSchema } from "@matrix-os/contracts";
import type { NotificationChatView } from "@/lib/web-notification-client";

export function createNotificationChatPresence() {
  let view: NotificationChatView = null;
  let current: symbol | null = null;
  let listener: ((view: NotificationChatView) => void) | null = null;
  return {
    select(next: NonNullable<NotificationChatView>) {
      const selection = Symbol("visible Chat");
      current = selection;
      view = next;
      listener?.(view);
      return () => {
        if (current !== selection) return;
        current = null;
        view = null;
        listener?.(view);
      };
    },
    subscribe(next: (view: NotificationChatView) => void) {
      listener = next;
      next(view);
      return () => { if (listener === next) listener = null; };
    },
  };
}

export const NotificationChatPresenceContext = createContext<ReturnType<typeof createNotificationChatPresence> | null>(null);

export function useNotificationChatPresence(chatId: string | undefined, active: boolean, runActive: boolean) {
  const presence = use(NotificationChatPresenceContext);
  useLayoutEffect(() => {
    if (!active || !presence) return;
    const chat = CanonicalChatIdSchema.safeParse(chatId);
    if (chat.success) return presence.select({ chatId: chat.data, runActive });
  }, [presence, chatId, active, runActive]);
}
