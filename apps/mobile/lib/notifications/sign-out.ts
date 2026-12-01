import { Platform } from "react-native";
import { queuePushChange } from "@/lib/push-registration-sync";
import { unregisterPushDelivery } from "@/lib/push";
import { confirmHostedDeliveryDetached, prepareNotificationSignOut, SELF_HOSTED_NOTIFICATION_OWNER } from "./native-state";

const DELIVERY_DETACH_DEADLINE_MS = 8_000;
let pendingSignOut: { ownerId: string; done: Promise<void> } | null = null;

interface NotificationSignOut {
  ownerId: string | undefined | null;
  getToken: () => Promise<string | null>;
  signOut: () => Promise<void>;
}

export function isNotificationSignOutInProgress(ownerId?: string | null): boolean {
  return pendingSignOut !== null && (ownerId === undefined || pendingSignOut.ownerId === ownerId);
}

/** Detach this install and sweep newly delivered alerts before clearing Clerk. */
export function signOutWithNotifications(input: NotificationSignOut): Promise<void> {
  if (Platform.OS === "web") return input.signOut();
  if (pendingSignOut) return pendingSignOut.done;
  const ownerId = input.ownerId ?? SELF_HOSTED_NOTIFICATION_OWNER;
  const cleanup = prepareNotificationSignOut(ownerId);
  const done = finishSignOut(input, cleanup).finally(() => {
    cleanup.release();
    pendingSignOut = null;
  });
  pendingSignOut = { ownerId, done };
  return done;
}

async function finishSignOut(input: NotificationSignOut, cleanup: ReturnType<typeof prepareNotificationSignOut>): Promise<void> {
  try {
    const gateways = await cleanup.ready;
    if (!gateways) return;
    if (input.ownerId) await detachDelivery(input.ownerId, gateways, input.getToken, cleanup.isCurrent);
  } catch (error: unknown) {
    console.warn("[mobile] Notification delivery cleanup unavailable", error instanceof Error ? error.name : "UnknownError");
  }
  try {
    if (!await cleanup.complete()) return;
  } catch (error: unknown) {
    console.warn("[mobile] Notification sign-out cleanup unavailable", error instanceof Error ? error.name : "UnknownError");
  }
  if (cleanup.isCurrent()) await input.signOut();
}

async function detachDelivery(
  ownerId: string,
  gateways: string[],
  getToken: () => Promise<string | null>,
  isCurrent: () => boolean,
): Promise<void> {
  if (gateways.length === 0 || !isCurrent()) return;
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(() => { deadline.abort(); resolve(); }, DELIVERY_DETACH_DEADLINE_MS);
  });
  try {
    const detach = queuePushChange(async () => {
      if (deadline.signal.aborted || !isCurrent()) return;
      const token = await Promise.race([getToken(), expired.then(() => null)]);
      if (!token || deadline.signal.aborted || !isCurrent()) return;
      await Promise.all(gateways.map(async (gatewayUrl) => {
        try {
          const detached = await unregisterPushDelivery({ gatewayUrl, clerkToken: token, signal: deadline.signal });
          if (detached) await confirmHostedDeliveryDetached(ownerId, gatewayUrl);
        } catch (error: unknown) {
          if (!deadline.signal.aborted) {
            console.warn("[mobile] Push delivery unregister unavailable", error instanceof Error ? error.name : "UnknownError");
          }
        }
      }));
    });
    await Promise.race([detach, expired]);
  } finally {
    clearTimeout(timer);
  }
}
