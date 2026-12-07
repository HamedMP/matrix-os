"use client";

import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import type { ChatCollaborationView } from "@matrix-os/ui";
import type { NotificationView } from "@matrix-os/contracts";
import { Button } from "@/components/ui/button";
import { ShellNotificationCard } from "@/components/ShellNotificationCard";
import { ShellNotificationPortal } from "@/components/ShellNotificationPortal";
import { openTerminalSession } from "@/lib/terminal-session-open";
import { NotificationChatPresenceContext } from "./NotificationChatPresence";
import { startWebNotificationClient, type BrowserNotification } from "@/lib/web-notification-client";
import {
  acknowledgeOpenedNotification,
  browserNotificationUrl,
  notificationThreadTerminal,
  readBrowserNotificationHandoff,
} from "@/lib/web-notification-navigation";

const MAX_VISIBLE_CARDS = 50;
type BrowserCard = { notification: BrowserNotification; onDisplayed?: () => void; askPermission: boolean };

function canConnectBrowserNotifications() {
  const search = new URLSearchParams(location.search);
  return window.top === window && search.get("embed") !== "electron"
    && !/\bElectron\//i.test(navigator.userAgent);
}

function createTitleBadge() {
  let base = document.title;
  let lastTitle: string | undefined;
  return (count: number) => {
    if (document.title !== lastTitle) base = document.title;
    lastTitle = count ? "(" + count + ") " + base : base;
    document.title = lastTitle;
  };
}

function useNotificationClient(gatewayUrl: string, authority: string, isMobile: boolean) {
  const presence = use(NotificationChatPresenceContext);
  const connection = useRef<ReturnType<typeof startWebNotificationClient> | null>(null);
  const mountGeneration = useRef(0);
  const [cards, setCards] = useState<BrowserCard[]>([]);
  const canOpen = useEffectEvent(async (verifiedGatewayUrl: string, target: NotificationView["target"], signal: AbortSignal) =>
    target.type === "chat" || (!isMobile && Boolean(await notificationThreadTerminal(verifiedGatewayUrl, target.threadId, signal))));

  useEffect(() => {
    if (!canConnectBrowserNotifications()) return;
    const generation = ++mountGeneration.current;
    const client = startWebNotificationClient({
      gatewayUrl, authority,
      showCard: (notification, askPermission, onDisplayed) => setCards(current =>
        [...current.filter(card => card.notification.id !== notification.id), { notification, askPermission, onDisplayed }].slice(-MAX_VISIBLE_CARDS)),
      removeCard: (id) => setCards(current => current.filter(card => card.notification.id !== id)),
      updateBadge: createTitleBadge(),
      canOpen,
    });
    connection.current = client;
    const unsubscribe = presence?.subscribe(client.setView);
    return () => {
      connection.current = null;
      unsubscribe?.();
      client.stop();
      // Strict Mode can immediately restart this same owner effect on a fresh page.
      queueMicrotask(() => { if (mountGeneration.current === generation) void client.closeOwnedBanners(); });
    };
  }, [gatewayUrl, authority, presence]);

  const clearPermissionPrompt = () => setCards(current => current.map(card => ({ ...card, askPermission: false })));
  return { cards, connection, clearPermissionPrompt };
}

function useOpenedNotificationEntry(gatewayUrl: string, authority: string, isMobile: boolean) {
  const presence = use(NotificationChatPresenceContext);
  const onOpenThread = useEffectEvent(async (threadId: string, signal: AbortSignal) => {
    if (isMobile) return false;
    const terminal = await notificationThreadTerminal(gatewayUrl, threadId, signal);
    if (!terminal || signal.aborted) return false;
    openTerminalSession(terminal);
    return true;
  });
  useEffect(() => {
    if (!canConnectBrowserNotifications()) return;
    const url = new URL(location.href);
    const handoff = readBrowserNotificationHandoff(url.searchParams);
    if (!handoff) return;
    const scope = new AbortController();
    const isCurrent = () => !scope.signal.aborted && location.href === url.href;
    const confirmOpen = async () => {
      if (!isCurrent()) return;
      const confirmed = await acknowledgeOpenedNotification(gatewayUrl, handoff.id, scope.signal);
      if (!confirmed || !isCurrent()) return;
      url.searchParams.delete("notification");
      url.searchParams.delete("thread");
      window.history.replaceState(window.history.state, "", url);
    };

    const { target } = handoff;
    if (target.type === "thread") {
      void onOpenThread(target.threadId, scope.signal).then(opened => { if (opened) void confirmOpen(); });
      return () => scope.abort();
    }

    let visibleChatId: string | undefined;
    let submitted = false;
    const unsubscribe = presence?.subscribe(view => {
      visibleChatId = view?.chatId;
      if (visibleChatId !== target.chatId || submitted) return;
      // Let the committed view and owner cleanup settle before ending a reminder.
      queueMicrotask(() => {
        if (submitted || visibleChatId !== target.chatId || !isCurrent()) return;
        submitted = true;
        void confirmOpen();
      });
    }, "handoff");
    return () => {
      scope.abort();
      unsubscribe?.();
    };
  }, [gatewayUrl, authority, presence]);
}

function WebNotifications({ gatewayUrl, authority, isMobile }: { gatewayUrl: string; authority: string; isMobile: boolean }) {
  const { cards, connection, clearPermissionPrompt } = useNotificationClient(gatewayUrl, authority, isMobile);
  useOpenedNotificationEntry(gatewayUrl, authority, isMobile);
  if (!cards.length) return null;

  return (
    <ShellNotificationPortal>
      {cards.map(({ notification, askPermission, onDisplayed }) => (
        <ShellNotificationCard key={notification.id} role="status" className="ph-no-capture rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg">
          <div className="text-sm font-medium" ref={element => { if (element) onDisplayed?.(); }}>{notification.title}</div>
          {notification.body && <p className="mt-1 break-words text-sm text-muted-foreground">{notification.body}</p>}
          <div className="mt-2 flex flex-wrap gap-1">
            {notification.target ? <Button size="sm" onClick={() => {
              const client = connection.current;
              if (!client || notification.target === null) return;
              const scope = client.scope();
              if (!scope) return;
              window.location.assign(browserNotificationUrl(notification, scope));
            }}>Open</Button> : null}
            <Button size="sm" variant="ghost" onClick={() => connection.current?.dismiss(notification.id)}>Dismiss</Button>
            {askPermission && (
              <Button size="sm" variant="ghost" onClick={() => {
                void Notification.requestPermission().then(permission => {
                  if (permission !== "default") clearPermissionPrompt();
                  connection.current?.refreshPermission();
                }).catch((error: unknown) => {
                  console.warn("[notifications] browser permission request failed:", (error as Error).name);
                });
              }}>Allow browser notifications</Button>
            )}
          </div>
        </ShellNotificationCard>
      ))}
    </ShellNotificationPortal>
  );
}

export function ShellOwnerNotifications({
  userId, collaborationView, nativeActorId, gatewayUrl, authority, isMobile,
}: {
  userId?: string | null;
  collaborationView?: ChatCollaborationView;
  nativeActorId?: string | null;
  gatewayUrl: string;
  authority: string;
  isMobile: boolean;
}) {
  if (!userId || collaborationView || nativeActorId) return null;
  return <WebNotifications gatewayUrl={gatewayUrl} authority={authority} isMobile={isMobile} />;
}
