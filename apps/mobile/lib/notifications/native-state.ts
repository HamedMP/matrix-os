import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { z } from "zod/v4";
import { MatrixComputerHandleSchema, NotificationRuntimeIdentitySchema } from "@matrix-os/contracts";

import { mobileHostedStorageKey } from "@/lib/hosted-origin";
import { parseHostedGatewayUrl } from "@/lib/storage";
import { ownerDeliveryTargets, recordDeliveryTargets, retireDeliveryTarget } from "./delivery-targets";
import { parseNotificationAlert, sameNotificationRuntime, type NotificationRuntime } from "./wire";

export const DISMISS_TASK_NAME = "matrix-os-dismiss-notifications";
export const SELF_HOSTED_NOTIFICATION_OWNER = "self-hosted";
const SCOPE_KEY = mobileHostedStorageKey("matrix_os_native_notification_scope");
const STORE_OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const MAX_KNOWN_COMPUTERS = 8;
const MAX_PRESENTED_ALERTS = 512;
const MAX_GATEWAY_URL_LENGTH = 2_048;
const ScopeSchema = z.strictObject({
  ownerId: z.string().min(1).max(256),
  gatewayUrl: z.string().min(1).max(MAX_GATEWAY_URL_LENGTH).nullable(),
  // Older native scopes still establish a previous account for privacy cleanup.
  handle: MatrixComputerHandleSchema.nullable().optional(),
  knownHandles: z.array(MatrixComputerHandleSchema).max(MAX_KNOWN_COMPUTERS).optional(),
  knownRuntimes: z.array(NotificationRuntimeIdentitySchema.required({ runtimeSlot: true }).strict())
    .max(MAX_KNOWN_COMPUTERS).default([]),
  knownGateways: z.array(z.string().min(1).max(MAX_GATEWAY_URL_LENGTH)).max(MAX_KNOWN_COMPUTERS).optional(),
  signingOut: z.literal(true).optional(),
});
type Scope = z.infer<typeof ScopeSchema>;

let scopeVersion = 0;
let liveBadgeRevision = 0;
let signingOutVersion: number | null = null;
let nativeChanges: Promise<unknown> = Promise.resolve();

function queueNativeChange<T>(change: () => Promise<T>): Promise<T> {
  const result = nativeChanges.then(change);
  nativeChanges = Promise.allSettled([result]);
  return result;
}

async function readScope(): Promise<Scope | null> {
  const encoded = await SecureStore.getItemAsync(SCOPE_KEY, STORE_OPTIONS);
  if (encoded === null) return null;
  try {
    const scope = ScopeSchema.safeParse(JSON.parse(encoded));
    return scope.success ? scope.data : null;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function storeScope(scope: Scope) {
  return SecureStore.setItemAsync(SCOPE_KEY, JSON.stringify(scope), STORE_OPTIONS);
}

function warnNative(error: unknown) {
  console.warn("[mobile] Notification state unavailable", error instanceof Error ? error.name : "UnknownError");
}

export function loadNotificationTaskManager(): typeof import("expo-task-manager") | null {
  try {
    // Older builds do not contain the native module and would throw on import.
    return require("expo-task-manager") as typeof import("expo-task-manager");
  } catch (error: unknown) {
    warnNative(error);
    return null;
  }
}

async function setDismissTaskRegistered(registered: boolean): Promise<void> {
  try {
    const taskManager = loadNotificationTaskManager();
    if (!taskManager || !await taskManager.isAvailableAsync()) return;
    const current = await taskManager.isTaskRegisteredAsync(DISMISS_TASK_NAME);
    if (current === registered) return;
    if (registered) await Notifications.registerTaskAsync(DISMISS_TASK_NAME);
    else await Notifications.unregisterTaskAsync(DISMISS_TASK_NAME);
  } catch (error: unknown) {
    // An older development client can lack the A3 native module. Foreground
    // recovery still works if the presentation APIs are present.
    warnNative(error);
  }
}

export function capturePresentedNotifications(notifications: Notifications.Notification[]) {
  return notifications.slice(0, MAX_PRESENTED_ALERTS).flatMap(({ request }) => {
    const alert = parseNotificationAlert(request.content.data);
    return alert ? [{
      handle: alert.handle, runtimeSlot: alert.runtimeSlot, eventId: alert.notificationId, nativeId: request.identifier,
    }] : [];
  });
}
type PresentedNotification = ReturnType<typeof capturePresentedNotifications>[number];

function samePresentedAlert(left: PresentedNotification, right: PresentedNotification): boolean {
  return left.nativeId === right.nativeId && left.eventId === right.eventId
    && left.handle === right.handle && left.runtimeSlot === right.runtimeSlot;
}

function readLastManagedTap(): PresentedNotification | undefined {
  try {
    const response = Notifications.getLastNotificationResponse();
    return response ? capturePresentedNotifications([response.notification])[0] : undefined;
  } catch (error: unknown) {
    warnNative(error);
    return undefined;
  }
}

async function dismissPresented(
  notifications: PresentedNotification[],
  isCurrent: () => boolean | Promise<boolean>,
): Promise<{ dismissed: number; failed: boolean }> {
  let dismissed = 0;
  let failed = false;
  for (const { nativeId } of notifications) {
    if (!await isCurrent()) break;
    try {
      await Notifications.dismissNotificationAsync(nativeId);
      dismissed += 1;
    } catch (error: unknown) {
      failed = true;
      warnNative(error);
    }
  }
  return { dismissed, failed };
}

async function clearPreviousNotifications(isCurrent: () => boolean): Promise<void> {
  const previousTap = readLastManagedTap();
  try {
    const snapshot = capturePresentedNotifications(await Notifications.getPresentedNotificationsAsync());
    if (!isCurrent()) return;
    if (snapshot.length > 0) {
      const current = capturePresentedNotifications(await Notifications.getPresentedNotificationsAsync());
      await dismissPresented(current.filter((alert) => snapshot.some((prior) => samePresentedAlert(alert, prior))), isCurrent);
    }
  } catch (error: unknown) {
    warnNative(error);
  }
  if (!previousTap || !isCurrent()) return;
  const currentTap = readLastManagedTap();
  if (currentTap && samePresentedAlert(previousTap, currentTap)) {
    try {
      Notifications.clearLastNotificationResponse();
    } catch (error: unknown) {
      warnNative(error);
    }
  }
}

async function setBadge(count: number): Promise<void> {
  try {
    await Notifications.setBadgeCountAsync(count);
  } catch (error: unknown) {
    warnNative(error);
  }
}

function hasLegacyTargets(scope: Scope): boolean {
  return scope.knownGateways !== undefined || scope.handle !== undefined || scope.knownHandles !== undefined;
}

async function migrateLegacyTargets(scope: Scope): Promise<void> {
  if (!hasLegacyTargets(scope)) return;
  const gatewayUrls = [...(scope.knownGateways ?? []), ...(scope.gatewayUrl ? [scope.gatewayUrl] : [])];
  if (!await recordDeliveryTargets(scope.ownerId, gatewayUrls)) {
    throw new Error("Push delivery targets could not be retained.");
  }
  const { ownerId, gatewayUrl, knownRuntimes, signingOut } = scope;
  await storeScope({ ownerId, gatewayUrl, knownRuntimes, signingOut });
}

async function removeNativeScope(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(SCOPE_KEY, STORE_OPTIONS);
  } finally {
    await setDismissTaskRegistered(false);
  }
}

export function notificationDeliveryGuard(): () => boolean {
  const version = scopeVersion;
  return () => version === scopeVersion && signingOutVersion !== version;
}

/** Verify the selected delivery scope after foreground reconciliation renewed its generation. */
export async function matchesNotificationDeliveryScope(ownerId: string, gatewayUrl: string): Promise<boolean> {
  const isCurrent = notificationDeliveryGuard();
  await nativeChanges;
  if (!isCurrent()) return false;
  const scope = await readScope();
  return isCurrent() && scope?.ownerId === ownerId
    && scope.gatewayUrl === gatewayUrl && !scope.signingOut;
}

/** Fence writes immediately and keep the departing scope for a fresh post-detach sweep. */
export function prepareNotificationSignOut(ownerId: string) {
  const version = ++scopeVersion;
  signingOutVersion = version;
  const isCurrent = () => version === scopeVersion;
  const ready = queueNativeChange(async () => {
    const scope = await readScope();
    if (!isCurrent() || (scope && scope.ownerId !== ownerId)) return null;
    if (scope) {
      const closing: Scope = { ...scope, signingOut: true };
      await storeScope(closing);
      await setDismissTaskRegistered(false);
      if (!isCurrent()) return null;
      await migrateLegacyTargets(closing);
    }
    return ownerDeliveryTargets(ownerId);
  });
  return {
    ready,
    isCurrent,
    complete: () => queueNativeChange(async () => {
      if (!isCurrent()) return false;
      const scope = await readScope();
      if (!isCurrent() || (scope && scope.ownerId !== ownerId)) return false;
      if (scope) {
        await clearPreviousNotifications(isCurrent);
        if (!isCurrent()) return false;
        // A failed migration leaves legacy detach targets available for a later authenticated retry.
        if (!hasLegacyTargets(scope)) await removeNativeScope();
        if (isCurrent() && scope.gatewayUrl) await setBadge(0);
      }
      return isCurrent();
    }),
    release: () => {
      if (signingOutVersion === version) signingOutVersion = null;
    },
  };
}

export function confirmHostedDeliveryDetached(ownerId: string, gatewayUrl: string): Promise<void> {
  return queueNativeChange(() => retireDeliveryTarget(ownerId, gatewayUrl));
}

/** Whether any of this owner's Matrix Cloud computers may still deliver to this phone. */
export function hasHostedDeliveryTargets(ownerId: string): Promise<boolean> {
  return queueNativeChange(async () => (await ownerDeliveryTargets(ownerId)).length > 0);
}

/** Starts a new native scope before a preceding request can mutate the device. */
export function beginNotificationScope(ownerId: string | null, gatewayUrl: string | null) {
  const version = ++scopeVersion;
  const isCurrent = () => version === scopeVersion;
  const ready = queueNativeChange(async () => {
    if (!isCurrent()) return;
    const previous = await readScope();
    if (!isCurrent()) return;
    if (previous) await migrateLegacyTargets(previous);
    if (!isCurrent()) return;
    const sameOwner = previous?.ownerId === ownerId;
    // Loading the active computer for an unchanged account is not a switch.
    if (sameOwner && ownerId !== null && gatewayUrl === null) return previous;
    const sameComputer = sameOwner && previous?.gatewayUrl === gatewayUrl && !previous.signingOut;
    // Keep the prior binding until its native snapshot is cleared. A superseding
    // account transition can then retry the sweep before activating its scope.
    if (previous && !sameOwner) await clearPreviousNotifications(isCurrent);
    if (!isCurrent()) return;
    if (ownerId === null) {
      await removeNativeScope();
    } else if (!sameComputer) {
      await storeScope({
        ownerId,
        gatewayUrl,
        knownRuntimes: sameOwner ? previous.knownRuntimes : [],
      });
      if (!sameOwner) await setDismissTaskRegistered(false);
    }
    if (isCurrent() && previous?.gatewayUrl && !sameComputer) await setBadge(0);
    return previous;
  });
  return { version, ready };
}

/** Record the exact delivery target before a hosted enrollment can write remotely. */
export async function rememberHostedDeliveryTarget(ownerId: string, gatewayUrl: string): Promise<(() => boolean) | null> {
  const target = parseHostedGatewayUrl(gatewayUrl);
  if (!target?.handle || target.url !== gatewayUrl) return null;
  const isCurrent = notificationDeliveryGuard();
  return queueNativeChange(async () => {
    const current = await readScope();
    if (!isCurrent() || current?.ownerId !== ownerId || current.gatewayUrl !== gatewayUrl || current.signingOut) return null;
    if (!await recordDeliveryTargets(ownerId, [gatewayUrl])) throw new Error("Push registration is unavailable for this computer.");
    return isCurrent() ? isCurrent : null;
  });
}

export function notificationBadgeRevision(): number {
  return liveBadgeRevision;
}

export function applyLiveNotificationBadge(count: number, canWrite: () => boolean): Promise<void> {
  const revision = ++liveBadgeRevision;
  return queueNativeChange(async () => {
    if (revision === liveBadgeRevision && canWrite()) await setBadge(count);
  });
}

export function commitOpenNotifications(input: {
  version: number;
  signal: AbortSignal;
  handle: string;
  runtimeSlot?: string;
  ids: Set<string>;
  badge: number;
  badgeRevision?: number;
  snapshot: PresentedNotification[];
}): Promise<void> {
  const isCurrent = () => input.version === scopeVersion && !input.signal.aborted;
  const canWriteBadge = () => isCurrent() && (input.badgeRevision ?? liveBadgeRevision) === liveBadgeRevision;
  return queueNativeChange(async () => {
    if (!isCurrent()) return;
    const current = await readScope();
    if (!isCurrent() || !current || current.signingOut) return;
    // A custom gateway can supply its own badge. Its self-assigned handle
    // cannot identify the hosted alerts already on the device.
    const expected = current.gatewayUrl ? parseHostedGatewayUrl(current.gatewayUrl) : null;
    if (!expected?.handle) {
      if (canWriteBadge()) await setBadge(input.badge);
      return;
    }
    const { handle, runtimeSlot } = input;
    if (runtimeSlot === undefined || !sameNotificationRuntime(input, expected)) return;
    const runtime: NotificationRuntime = { handle, runtimeSlot };
    if (!sameNotificationRuntime(current.knownRuntimes.at(-1) ?? { handle: null }, runtime)) {
      const otherRuntimes = current.knownRuntimes.filter((known) => !sameNotificationRuntime(known, runtime));
      await storeScope({ ...current, knownRuntimes: [...otherRuntimes, runtime].slice(-MAX_KNOWN_COMPUTERS) });
    }
    if (!isCurrent()) return;
    await setDismissTaskRegistered(true);
    if (!isCurrent()) return;
    const stale = input.snapshot.filter((alert) => sameNotificationRuntime(alert, runtime) && !input.ids.has(alert.eventId));
    if (stale.length > 0) {
      try {
        // A newer alert can replace the same native request while pages load.
        const presented = capturePresentedNotifications(await Notifications.getPresentedNotificationsAsync());
        const stillStale = presented.filter((alert) => stale.some(
          (prior) => samePresentedAlert(alert, prior),
        ));
        await dismissPresented(stillStale, isCurrent);
      } catch (error: unknown) {
        warnNative(error);
      }
    }
    if (canWriteBadge()) await setBadge(input.badge);
  });
}

export function applyBackgroundDismiss(
  dismiss: { handle: string; runtimeSlot?: string; notificationIds: readonly string[] },
  canDismiss: () => boolean = () => true,
) {
  const scopeIsCurrent = notificationDeliveryGuard();
  const isCurrent = () => scopeIsCurrent() && canDismiss();
  return queueNativeChange(async () => {
    if (!isCurrent()) return { dismissed: 0, failed: false };
    const scope = await readScope();
    if (!isCurrent() || scope?.signingOut || !scope?.knownRuntimes.some((runtime) => sameNotificationRuntime(dismiss, runtime))) {
      return { dismissed: 0, failed: false };
    }
    const presented = capturePresentedNotifications(await Notifications.getPresentedNotificationsAsync());
    return dismissPresented(
      presented.filter((alert) => sameNotificationRuntime(alert, dismiss) && dismiss.notificationIds.includes(alert.eventId)),
      async () => {
        if (!isCurrent()) return false;
        // A task can run in a different JS context from the foreground account boundary.
        const current = await readScope();
        return isCurrent() && current?.ownerId === scope.ownerId && !current.signingOut
          && current.knownRuntimes.some((runtime) => sameNotificationRuntime(dismiss, runtime));
      },
    );
  });
}
