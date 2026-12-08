import { RUNTIME_WAKE_ATTEMPT_TIMEOUT_MS, RUNTIME_WAKE_BUDGET_MS } from "@matrix-os/contracts/runtime-lifecycle";
import { Platform } from "react-native";
import { queuePushChange } from "@/lib/push-registration-sync";
import { unregisterPushDelivery } from "@/lib/push";
import { confirmHostedDeliveryDetached, prepareNotificationSignOut, SELF_HOSTED_NOTIFICATION_OWNER } from "./native-state";
import { clearDeviceSecret } from "./mobile-actions";

// A write can use the full wake retry budget and finish its last attempt.
const PUSH_WRITE_DRAIN_MS = RUNTIME_WAKE_BUDGET_MS + RUNTIME_WAKE_ATTEMPT_TIMEOUT_MS;
let pendingSignOut: { ownerId: string; done: Promise<void> } | null = null;
let signOutListeners: readonly (() => void)[] = [];

export function subscribeNotificationSignOut(listener: () => void): () => void {
  signOutListeners = [...signOutListeners, listener];
  return () => { signOutListeners = signOutListeners.filter((existing) => existing !== listener); };
}

function publishSignOut(): void {
  for (const listener of signOutListeners) listener();
}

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
    publishSignOut();
  });
  pendingSignOut = { ownerId, done };
  publishSignOut();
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
    // Spec 2794 §6: the push-action device secret does not outlive the session.
    await clearDeviceSecret();
  } catch (error: unknown) {
    console.warn("[mobile] Device secret cleanup unavailable", error instanceof Error ? error.name : "UnknownError");
  }
  try {
    if (!await cleanup.complete()) return;
  } catch (error: unknown) {
    console.warn("[mobile] Notification sign-out cleanup unavailable", error instanceof Error ? error.name : "UnknownError");
  }
  if (cleanup.isCurrent()) await input.signOut();
}

function deadline(milliseconds: number) {
  const controller = new AbortController();
  let resolveExpiry!: () => void;
  const expired = new Promise<void>((resolve) => { resolveExpiry = resolve; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => clearTimeout(timer);
  const restart = (duration: number) => {
    cancel();
    timer = setTimeout(() => { controller.abort(); resolveExpiry(); }, duration);
  };
  restart(milliseconds);
  return { signal: controller.signal, expired, cancel, restart };
}

async function detachDelivery(
  ownerId: string,
  gateways: string[],
  getToken: () => Promise<string | null>,
  isCurrent: () => boolean,
): Promise<void> {
  if (gateways.length === 0 || !isCurrent()) return;
  const limit = deadline(PUSH_WRITE_DRAIN_MS);
  try {
    const detach = queuePushChange(async () => {
      if (limit.signal.aborted || !isCurrent()) return;
      // Waiting for an earlier write does not spend the runtime wake budget.
      limit.restart(RUNTIME_WAKE_BUDGET_MS);
      const token = await Promise.race([getToken(), limit.expired.then(() => null)]);
      if (!token || limit.signal.aborted || !isCurrent()) return;
      // Keep the write queue occupied until the requests have settled, even if
      // the local sign-out has reached its deadline.
      await Promise.all(gateways.map(async (gatewayUrl) => {
        try {
          const detached = await unregisterPushDelivery({ gatewayUrl, clerkToken: token, signal: limit.signal });
          if (detached) await confirmHostedDeliveryDetached(ownerId, gatewayUrl);
        } catch (error: unknown) {
          if (!limit.signal.aborted) {
            console.warn("[mobile] Push delivery unregister unavailable", error instanceof Error ? error.name : "UnknownError");
          }
        }
      }));
    });
    await Promise.race([detach, limit.expired]);
  } finally {
    limit.cancel();
  }
}
