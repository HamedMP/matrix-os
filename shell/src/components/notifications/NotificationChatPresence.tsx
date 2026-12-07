"use client";

import { createContext, use, useLayoutEffect } from "react";
import { CanonicalChatIdSchema } from "@matrix-os/contracts";
import type { NotificationChatView } from "@/lib/web-notification-client";

export function createNotificationChatPresence() {
  let view: NotificationChatView = null;
  let current: symbol | null = null;
  type Listener = (view: NotificationChatView) => void;
  const listeners: Record<"socket" | "handoff", Listener | null> = { socket: null, handoff: null };
  function emit() {
    listeners.socket?.(view);
    listeners.handoff?.(view);
  }
  return {
    select(next: NonNullable<NotificationChatView>) {
      const selection = Symbol("visible Chat");
      current = selection;
      view = next;
      emit();
      return () => {
        if (current !== selection) return;
        current = null;
        view = null;
        emit();
      };
    },
    subscribe(next: Listener, channel: keyof typeof listeners = "socket") {
      listeners[channel] = next;
      next(view);
      return () => { if (listeners[channel] === next) listeners[channel] = null; };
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
