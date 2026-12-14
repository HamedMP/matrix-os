import { useLayoutEffect } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import * as Notifications from "expo-notifications";
import { useAuth } from "@clerk/clerk-expo";
import { combineAbortSignals } from "@matrix-os/contracts/runtime-lifecycle";

import {
  beginNotificationScope, capturePresentedNotifications, commitOpenNotifications, notificationBadgeRevision, SELF_HOSTED_NOTIFICATION_OWNER,
} from "@/lib/notifications/native-state";
import { fetchOpenNotifications } from "@/lib/notifications/requests";
import { isNotificationSignOutInProgress } from "@/lib/notifications/sign-out";
import { parseHostedGatewayUrl } from "@/lib/storage";
import { useNotificationComputer } from "@/lib/use-notification-computer";
import { createRequestTimeout } from "@/lib/requests/http";

const RECONCILE_DEADLINE_MS = 30_000;

async function capturePresented() {
  try {
    return capturePresentedNotifications(await Notifications.getPresentedNotificationsAsync());
  } catch (error: unknown) {
    console.warn("[mobile] Presented notifications unavailable", error instanceof Error ? error.name : "UnknownError");
    return [];
  }
}

/** Reconciles the phone with the selected owner computer when the app returns. */
export function NativeNotificationSync() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const { client, url } = useNotificationComputer();
  const ownerId = isSignedIn ? userId ?? null : client ? SELF_HOSTED_NOTIFICATION_OWNER : null;

  useLayoutEffect(() => {
    if (!isLoaded || Platform.OS === "web" || isNotificationSignOutInProgress(ownerId)) return;
    const prepareScope = () => {
      const scope = beginNotificationScope(ownerId, url);
      void scope.ready.catch((error: unknown) => {
        console.warn("[mobile] Notification scope unavailable", error instanceof Error ? error.name : "UnknownError");
      });
      return scope;
    };
    let scope = prepareScope();
    if (!ownerId || !client || !url) return;

    let run: AbortController | null = null;
    let wasActive = false;
    const route = parseHostedGatewayUrl(url);
    const expectedRuntime = route?.handle ? { handle: route.handle, runtimeSlot: route.runtimeSlot } : null;
    async function reconcile(signal: AbortSignal, target: typeof scope) {
      try {
        await target.ready;
        if (signal.aborted || isNotificationSignOutInProgress(ownerId) || !client || !url) return;
        const token = await client.getAuthToken();
        if (signal.aborted || isNotificationSignOutInProgress(ownerId) || !token) return;
        // Capture before asking the gateway so an alert that arrives while the
        // pages load cannot be declared absent by this reconciliation.
        const badgeRevision = notificationBadgeRevision();
        const snapshot = expectedRuntime ? await capturePresented() : [];
        const open = await fetchOpenNotifications({ token, gatewayUrl: url, expectedRuntime, signal });
        if (!open || isNotificationSignOutInProgress(ownerId)) return;
        await commitOpenNotifications({ ...open, version: target.version, signal, snapshot, badgeRevision });
      } catch (error: unknown) {
        if (signal.aborted) return;
        console.warn("[mobile] Notification reconciliation unavailable", error instanceof Error ? error.name : "UnknownError");
      }
    }

    const foreground = (state: AppStateStatus) => {
      if (state !== "active") {
        wasActive = false;
        run?.abort();
      } else if (!wasActive && !isNotificationSignOutInProgress(ownerId)) {
        wasActive = true;
        if (run !== null) scope = prepareScope();
        run = new AbortController();
        const deadline = createRequestTimeout(RECONCILE_DEADLINE_MS);
        const cancellation = combineAbortSignals(run.signal, deadline.signal);
        void reconcile(cancellation.signal, scope).finally(() => {
          cancellation.dispose();
          deadline.cancel();
        });
      }
    };

    const subscription = AppState.addEventListener("change", foreground);
    if (AppState.currentState === "active") foreground("active");
    return () => {
      subscription.remove();
      run?.abort();
    };
  }, [client, isLoaded, ownerId, url]);

  return null;
}
