import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState, Platform, Pressable, Text, View } from "react-native";
import { nativeApplicationVersion } from "expo-application";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { NotificationView } from "@matrix-os/contracts/notifications";

import { Icon } from "@/components/ui/Icon";
import { CloseIcon } from "@/components/ui/icons";
import type { GatewayClient } from "@/lib/gateway-client";
import { getNotificationDeviceId } from "@/lib/notifications/device-id";
import { applyBackgroundDismiss, applyLiveNotificationBadge } from "@/lib/notifications/native-state";
import { NotificationPresenceSocket, type NativeNotificationDestination } from "@/lib/notifications/presence-socket";
import { isNotificationSignOutInProgress, subscribeNotificationSignOut } from "@/lib/notifications/sign-out";
import { findNotificationTerminal } from "@/lib/notifications/thread-terminal";
import { openNotificationWebSocket, pinNotificationGatewayUrl } from "@/lib/notifications/transport";
import { useVisibleNotificationChat } from "@/lib/notifications/visible-chat";
import { parseHostedGatewayUrl } from "@/lib/storage";
import { useNotificationComputer } from "@/lib/use-notification-computer";

const BANNER_DURATION_MS = 10_000;

type OpenBanner = (
  destination: NativeNotificationDestination, gatewayUrl: string, isCurrent: () => boolean,
) => boolean | Promise<boolean>;

type VisibleBanner = { notification: NotificationView; destination: NativeNotificationDestination };
type VisibleTerminal = { ownerId: string; gatewayUrl: string; session: string };

export function NativeNotificationPresence({ open, visibleTerminal, chatGatewayUrl }: {
  open: OpenBanner;
  chatGatewayUrl: string | null;
  visibleTerminal?: VisibleTerminal | null;
}) {
  const { client, url, nativeOwnerId, key } = useNotificationComputer();
  if (Platform.OS === "web" || !client || !url || !nativeOwnerId) return null;
  const terminal = visibleTerminal?.ownerId === nativeOwnerId && visibleTerminal.gatewayUrl === url
    ? visibleTerminal.session : null;
  return <ForegroundNotificationPresence
    key={key} client={client} gatewayUrl={url} ownerId={nativeOwnerId} open={open}
    visibleTerminal={terminal} canOpenChats={chatGatewayUrl === url}
  />;
}

function ForegroundNotificationPresence({ client, gatewayUrl, ownerId, open, visibleTerminal, canOpenChats }: {
  client: GatewayClient;
  gatewayUrl: string;
  ownerId: string;
  open: OpenBanner;
  visibleTerminal: string | null;
  canOpenChats: boolean;
}) {
  const view = useVisibleNotificationChat();
  const socketRef = useRef<NotificationPresenceSocket | null>(null);
  const viewRef = useRef<typeof view>(null);
  const terminalRef = useRef<string | null>(null);
  const canOpenChatsRef = useRef(canOpenChats);
  const bannerRef = useRef<VisibleBanner | null>(null);
  const opening = useRef(0);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [banner, setBanner] = useState<VisibleBanner | null>(null);

  const dismiss = useCallback((id: string) => {
    if (bannerRef.current?.notification.id !== id) return;
    clearTimeout(expiry.current);
    bannerRef.current = null;
    setBanner(null);
  }, []);

  useLayoutEffect(() => {
    const currentView = canOpenChats && view?.ownerId === ownerId && view.gatewayUrl === gatewayUrl ? view : null;
    viewRef.current = currentView;
    terminalRef.current = visibleTerminal;
    canOpenChatsRef.current = canOpenChats;
    const socket = socketRef.current;
    socket?.setViewing(currentView);
    socket?.setViewingTerminal(visibleTerminal);
    const current = bannerRef.current;
    if (!canOpenChats && current?.destination.type === "chat") {
      socket?.acknowledgeBanner(current.notification.id, "unavailable");
      dismiss(current.notification.id);
    }
  }, [canOpenChats, dismiss, gatewayUrl, ownerId, view, visibleTerminal]);

  useLayoutEffect(() => {
    let disposed = false;
    let active = false;
    let deviceLookup: Promise<void> | null = null;
    const runtime = parseHostedGatewayUrl(gatewayUrl);
    const clearBanner = () => {
      clearTimeout(expiry.current);
      bannerRef.current = null;
      setBanner(null);
    };
    const reset = () => {
      opening.current += 1;
      clearBanner();
    };
    const isCurrent = () => !disposed && !isNotificationSignOutInProgress(ownerId);
    const canUseNative = () => isCurrent() && active;
    const display = (notification: NotificationView, destination: NativeNotificationDestination) => {
      if (!canUseNative() || bannerRef.current) return false;
      // Chat reads from the account's active computer even when this socket
      // is pinned to a different explicitly selected computer.
      if (destination.type === "chat" && !canOpenChatsRef.current) return false;
      const untilExpiry = notification.expiresAt ? Date.parse(notification.expiresAt) - Date.now() : BANNER_DURATION_MS;
      if (untilExpiry <= 0) return false;
      const banner = { notification, destination };
      bannerRef.current = banner;
      setBanner(banner);
      expiry.current = setTimeout(clearBanner, Math.min(BANNER_DURATION_MS, untilExpiry));
      return true;
    };
    const foreground = (state: typeof AppState.currentState) => {
      active = state === "active" && isCurrent();
      if (!active) {
        socketRef.current?.setActive(false);
        return;
      }
      if (socketRef.current) {
        socketRef.current.setActive(true);
        return;
      }
      if (deviceLookup) return;
      deviceLookup = getNotificationDeviceId().then((deviceId) => {
        if (!canUseNative()) return;
        const socket = new NotificationPresenceSocket({
          deviceId, appVersion: nativeApplicationVersion?.slice(0, 40) ?? "",
          connect: (signal) => openNotificationWebSocket(client, gatewayUrl, signal),
          findTerminal: (threadId, signal) => {
            const canRead = () => canUseNative() && !signal.aborted;
            const token = async () => {
              if (!canRead()) return null;
              const credential = await client.getAuthToken();
              return canRead() ? credential ?? null : null;
            };
            return findNotificationTerminal(token, pinNotificationGatewayUrl(gatewayUrl), threadId, canRead, signal);
          },
          current: isCurrent, display, clear: reset,
          badge: (count) => { void applyLiveNotificationBadge(count, canUseNative); },
          resolve: (ids) => {
            if (bannerRef.current && ids.includes(bannerRef.current.notification.id)) clearBanner();
            if (runtime?.handle) {
              void applyBackgroundDismiss({ handle: runtime.handle, runtimeSlot: runtime.runtimeSlot, notificationIds: ids }, canUseNative)
                .catch((error: unknown) => warnNotification(error));
            }
          },
        });
        socketRef.current = socket;
        socket.setViewing(viewRef.current);
        socket.setViewingTerminal(terminalRef.current);
        socket.setActive(true);
      }).catch((error: unknown) => {
        if (canUseNative()) warnNotification(error);
      }).finally(() => { deviceLookup = null; });
    };

    const appState = AppState.addEventListener("change", foreground);
    const signOut = subscribeNotificationSignOut(() => foreground(AppState.currentState));
    foreground(AppState.currentState);
    return () => {
      disposed = true;
      appState.remove();
      signOut();
      socketRef.current?.dispose();
      socketRef.current = null;
      reset();
    };
  }, [client, gatewayUrl, ownerId]);

  async function press({ notification, destination }: VisibleBanner): Promise<void> {
    if (bannerRef.current?.notification.id !== notification.id || AppState.currentState !== "active"
        || isNotificationSignOutInProgress(ownerId)) return;
    const socket = socketRef.current;
    if (!socket) return;
    const generation = ++opening.current;
    const isCurrent = () => opening.current === generation && AppState.currentState === "active"
      && !isNotificationSignOutInProgress(ownerId);
    dismiss(notification.id);
    try {
      const opened = await open(destination, gatewayUrl, isCurrent);
      if (opened && isCurrent()) socket.clicked(notification.id);
    } catch (error: unknown) {
      if (isCurrent()) warnNotification(error);
    }
  }

  return banner ? <NotificationBanner
    key={banner.notification.id}
    notification={banner.notification}
    onShown={() => {
      if (bannerRef.current !== banner) return;
      socketRef.current?.acknowledgeBanner(banner.notification.id, "displayed");
      AccessibilityInfo.announceForAccessibility([banner.notification.title, banner.notification.body].filter(Boolean).join(". "));
    }}
    onOpen={() => { void press(banner); }}
    onDismiss={() => { dismiss(banner.notification.id); }}
  /> : null;
}

function warnNotification(error: unknown): void {
  console.warn("[mobile] Foreground notification unavailable", error instanceof Error ? error.name : "UnknownError");
}

function NotificationBanner({ notification, onShown, onOpen, onDismiss }: {
  notification: NotificationView;
  onShown(): void;
  onOpen(): void;
  onDismiss(): void;
}) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const laidOut = useRef(false);
  const banner = (
    <View pointerEvents="box-none" style={[styles.host, { top: insets.top + theme.v2.space[8] }]}>
      <View testID="native-notification-banner" style={styles.banner} onLayout={() => {
        if (laidOut.current) return;
        laidOut.current = true;
        onShown();
      }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[notification.title, notification.body].filter(Boolean).join(". ")}
          accessibilityHint="Opens the conversation"
          onPress={onOpen}
          style={styles.message}
        >
          <Text style={styles.title} numberOfLines={2}>{notification.title}</Text>
          {notification.body ? <Text style={styles.body} numberOfLines={3}>{notification.body}</Text> : null}
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss notification" onPress={onDismiss} style={styles.close}>
          <Icon icon={CloseIcon} size={theme.v2.size.replyActionIcon} color={theme.v2.colors.textSubtle} />
        </Pressable>
      </View>
    </View>
  );
  return Platform.OS === "ios" ? <FullWindowOverlay>{banner}</FullWindowOverlay> : banner;
}

const styles = StyleSheet.create((theme) => ({
  host: {
    position: "absolute", left: 0, right: 0, zIndex: 1,
    alignItems: "center", paddingHorizontal: theme.v2.space[16],
  },
  banner: {
    width: "100%", flexDirection: "row", alignItems: "center",
    borderWidth: theme.v2.borderWidth.hairline, borderColor: theme.v2.colors.borderSubtle,
    borderRadius: theme.v2.radius.modal, borderCurve: "continuous",
    backgroundColor: theme.v2.colors.card, boxShadow: theme.v2.designShadows.lg,
  },
  message: {
    flex: 1, paddingLeft: theme.v2.space[16], paddingVertical: theme.v2.space[10],
    gap: theme.v2.space[2], minHeight: theme.v2.size.tapTarget,
  },
  title: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  body: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  close: {
    alignItems: "center", justifyContent: "center",
    minHeight: theme.v2.size.tapTarget, minWidth: theme.v2.size.tapTarget,
  },
}));
