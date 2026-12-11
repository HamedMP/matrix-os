import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { z } from "zod/v4";
import { CanonicalChatIdSchema, MatrixComputerHandleSchema, ThreadIdSchema } from "@matrix-os/contracts";
import {
  confirmHostedDeliveryDetached, hasHostedDeliveryTargets, notificationDeliveryGuard, rememberHostedDeliveryTarget,
} from "@/lib/notifications/native-state";
import { registerPlatformPushDevice, unregisterPlatformPushDevice } from "@/lib/notifications/platform-devices";
import { parseNotificationAlert, sameNotificationRuntime, type NotificationTarget } from "@/lib/notifications/wire";

import { fetchPushRegistrationStatus, refreshPushRegistration, unregisterPushRegistration, updatePushRegistration } from "@/lib/requests/settings";
import { ensureNotificationChannels } from "@/lib/notification-channels";
import { resolveRequestToken, type RequestToken } from "@/lib/requests/http";

const PUSH_TOKEN_KEY = "matrix_os_expo_push_token";
const PUSH_IDENTITY_KEY = "matrix_os_push_identity";

export type { NotificationTarget } from "@/lib/notifications/wire";

/**
 * Where tapping a notification leads: the chat or coding-agent thread it is
 * about, and the computer it came from when the payload names one. A null
 * target opens the chat list.
 */
export interface NotificationDestination {
  handle: string | null;
  runtimeSlot?: string;
  target: NotificationTarget | null;
}

// What gateways send until the notifications router: coding-agent pushes carry
// `{ category: "agent", threadId, chatId: "coding-agents" }`, where `chatId`
// names the push channel's own chat rather than a Matrix chat. Spec 652's A2
// adds the sending computer's `handle`; older computers leave it out.
const PreRouterPayloadSchema = z.object({
  threadId: z.unknown().optional(),
  chatId: z.unknown().optional(),
  handle: MatrixComputerHandleSchema.optional(),
});

const CHAT_LIST: NotificationDestination = { handle: null, target: null };

function hasNotificationVersion(data: unknown): boolean {
  return typeof data === "object" && data !== null && "v" in data;
}

export function parseNotificationDestination(data: unknown): NotificationDestination {
  if (hasNotificationVersion(data)) {
    const alert = parseNotificationAlert(data);
    if (!alert) return CHAT_LIST;
    const { handle, runtimeSlot, target } = alert;
    return { handle, ...(runtimeSlot === undefined ? {} : { runtimeSlot }), target };
  }
  const payload = PreRouterPayloadSchema.safeParse(data);
  if (!payload.success) return CHAT_LIST;
  const handle = payload.data.handle ?? null;
  const threadId = ThreadIdSchema.safeParse(payload.data.threadId);
  if (threadId.success) return { handle, target: { type: "thread", threadId: threadId.data } };
  const chatId = CanonicalChatIdSchema.safeParse(payload.data.chatId);
  return chatId.success ? { handle, target: { type: "chat", chatId: chatId.data } } : CHAT_LIST;
}

/** A tap on the notification itself, rather than one of its actions or a dismissal. */
export function isNotificationTap(response: Notifications.NotificationResponse): boolean {
  return response.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER;
}

/** What is on screen that a notification could be about, and on which computer. */
export type NotificationScreen =
  | { kind: "chat"; handle: string | null; runtimeSlot?: string; chatId: string }
  /** A terminal tab, named `workspaceId:tabId` as the terminal screen names it. */
  | { kind: "terminal"; handle: string | null; runtimeSlot?: string; session: string };

const SHOWN: Notifications.NotificationBehavior = {
  shouldShowBanner: true,
  shouldShowList: true,
  shouldPlaySound: true,
  shouldSetBadge: true,
};
const SHOWN_WITHOUT_BADGE: Notifications.NotificationBehavior = { ...SHOWN, shouldSetBadge: false };
const QUIET: Notifications.NotificationBehavior = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};

function isSilentDismissData(data: unknown): boolean {
  return typeof data === "object" && data !== null && "v" in data && data.v === 1
    && "type" in data && data.type === "dismiss";
}

export const defaultNotificationHandler: Notifications.NotificationHandler = {
  handleNotification: async (notification) => {
    const data = notification.request.content.data;
    if (isSilentDismissData(data)) return QUIET;
    return parseNotificationAlert(data) ? SHOWN_WITHOUT_BADGE : SHOWN;
  },
};

// Until the shell's notification router takes over, every notification shows.
Notifications.setNotificationHandler(defaultNotificationHandler);

/**
 * Expo drops a notification it gets no answer about within three seconds, so
 * the check gives up well before that, token refresh and lookup included.
 */
const FOREGROUND_DECISION_MS = 2_000;

/** `promise`'s value, or `fallback` once `ms` have passed without one. */
function within<T>(ms: number, promise: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Fetching the push token has no time limit of its own and can hang when the
 * phone cannot reach Apple or Google. Push changes run one at a time, so one
 * that never ends would hold the switch and every later re-registration.
 */
const PUSH_TOKEN_TIMEOUT_MS = 15_000;

/** Expo's push token for this install, or an error once the time limit passes. */
async function expoPushToken(
  options: Notifications.ExpoPushTokenOptions | undefined,
): Promise<Notifications.ExpoPushToken> {
  const token = await within(PUSH_TOKEN_TIMEOUT_MS, Notifications.getExpoPushTokenAsync(options), null);
  if (!token) throw new Error("Push token unavailable.");
  return token;
}

/**
 * Shows a notification that arrives while the app is open, unless it is about
 * the chat or thread already on screen. `threadTerminal` finds the terminal a
 * coding-agent thread runs in; a notification it cannot place in time shows.
 */
export function createNotificationHandler(input: {
  screen: () => NotificationScreen | null;
  currentRuntime: () => { handle: string | null; runtimeSlot?: string };
  threadTerminal: (threadId: string) => Promise<string | null>;
}): Notifications.NotificationHandler {
  return {
    handleNotification: async (notification) => {
      const data = notification.request.content.data;
      if (isSilentDismissData(data)) return QUIET;
      const destination = parseNotificationDestination(data);
      if (hasNotificationVersion(data) && !sameNotificationRuntime(destination, input.currentRuntime())) {
        return SHOWN_WITHOUT_BADGE;
      }
      if (await within(FOREGROUND_DECISION_MS, isOnScreen(destination, input), false)) return QUIET;
      return SHOWN;
    },
  };
}

async function isOnScreen(
  { handle, runtimeSlot, target }: NotificationDestination,
  { screen, threadTerminal }: Parameters<typeof createNotificationHandler>[0],
): Promise<boolean> {
  const shown = screen();
  if (!target || !shown) return false;
  // Ids are per computer: a notification that names one is about this screen
  // only when this screen is known to be on it.
  if (handle !== null && shown.handle !== handle) return false;
  if (runtimeSlot !== undefined && shown.runtimeSlot !== runtimeSlot) return false;
  if (target.type === "chat") return shown.kind === "chat" && shown.chatId === target.chatId;
  if (shown.kind !== "terminal") return false;
  try {
    return (await threadTerminal(target.threadId)) === shown.session;
  } catch (err: unknown) {
    console.warn("[mobile] Notification thread lookup failed:", err instanceof Error ? err.message : "unknown");
    return false;
  }
}

export function addNotificationResponseListener(
  handler: (response: Notifications.NotificationResponse) => void,
): Notifications.EventSubscription {
  return Notifications.addNotificationResponseReceivedListener(handler);
}

export interface PushRegistrationSession {
  clerkToken: RequestToken;
  gatewayUrl: string;
  /** The signed-in owner of an exact Matrix Cloud route. Never sent to the server. */
  ownerId?: string;
  /** Client-only account/computer identity for stale-response and event guards. */
  scopeKey?: string;
}

export class PushIdentityUnavailableError extends Error {
  constructor() {
    super("Push registration identity unavailable.");
    this.name = "PushIdentityUnavailableError";
  }
}

async function readExpoPushIdentity(): Promise<string> {
  const projectId = Constants.easConfig?.projectId
    ?? (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId;
  return (await expoPushToken(projectId ? { projectId } : undefined)).data;
}

async function pushIdentity(currentDelivery?: string): Promise<string> {
  const identity = await SecureStore.getItemAsync(PUSH_IDENTITY_KEY);
  if (identity) return identity;
  const cached = await SecureStore.getItemAsync(PUSH_TOKEN_KEY);
  const retained = cached ?? currentDelivery;
  if (retained) {
    await SecureStore.setItemAsync(PUSH_IDENTITY_KEY, retained);
    return retained;
  }
  // Older opt-out deleted the shared cache while other computers could still
  // have this phone registered. A cache miss is not proof of revocation.
  const permission = await Notifications.getPermissionsAsync();
  if (!permission.granted) throw new PushIdentityUnavailableError();
  await ensureNotificationChannels();
  const token = await readExpoPushIdentity();
  await SecureStore.setItemAsync(PUSH_IDENTITY_KEY, token);
  await SecureStore.setItemAsync(PUSH_TOKEN_KEY, token);
  return token;
}

/** null requires a deliberate per-computer choice; cached identity is not consent. */
export async function isPushNotificationsEnabled(input: PushRegistrationSession): Promise<boolean | null> {
  const token = await pushIdentity();
  return fetchPushRegistrationStatus({ ...input, expoPushToken: token });
}

const REGISTRATION_UNAVAILABLE = "Push registration is unavailable for this computer.";

async function prepareDelivery(input: PushRegistrationSession, isCurrent: () => boolean) {
  if (!isCurrent()) return null;
  if (!input.ownerId) return { clerkToken: input.clerkToken, isCurrent };
  const clerkToken = await resolveRequestToken(input.clerkToken, REGISTRATION_UNAVAILABLE);
  if (!isCurrent()) return null;
  // Record before the request because the gateway can commit even if the
  // response never arrives. Unregister is owner-scoped and idempotent.
  const scopeIsCurrent = await rememberHostedDeliveryTarget(input.ownerId, input.gatewayUrl);
  return scopeIsCurrent ? { clerkToken, isCurrent: () => isCurrent() && scopeIsCurrent() } : null;
}

export async function enablePushNotifications(input: PushRegistrationSession): Promise<void> {
  const isCurrent = notificationDeliveryGuard();
  if (!isCurrent()) throw new Error(REGISTRATION_UNAVAILABLE);
  await ensureNotificationChannels();
  const existing = await Notifications.getPermissionsAsync();
  const permission = existing.granted ? existing : await Notifications.requestPermissionsAsync();
  if (!permission.granted) throw new Error("Push notification permission was not granted.");

  const token = await readExpoPushIdentity();
  const delivery = await prepareDelivery(input, isCurrent);
  if (!delivery?.isCurrent()) throw new Error(REGISTRATION_UNAVAILABLE);
  const identity = await pushIdentity(token);

  // A saved identity is not opt-in. Persist it before the remote write so a
  // lost response or storage failure cannot leave an unidentifiable device row.
  if (!delivery.isCurrent()) throw new Error(REGISTRATION_UNAVAILABLE);
  await SecureStore.setItemAsync(PUSH_TOKEN_KEY, token);
  if (!delivery.isCurrent()) throw new Error(REGISTRATION_UNAVAILABLE);
  await updatePushRegistration({
    clerkToken: delivery.clerkToken,
    gatewayUrl: input.gatewayUrl,
    expoPushToken: token,
    identity,
    platform: Platform.OS,
    enabled: true,
  });
  registerWithPlatform(input, token, identity, delivery.isCurrent);
}

/**
 * Spec 652 C2: a Matrix Cloud computer's registration also registers the
 * phone with the platform. Only those sessions carry the owner's Clerk token;
 * self-hosted computers never reach the platform. Runs in the background, so
 * the platform cannot fail or delay the computer's registration.
 */
function registerWithPlatform(input: PushRegistrationSession, token: string, identity: string, isCurrent: () => boolean) {
  if (!input.ownerId) return;
  void registerPlatformPushDevice({ ownerId: input.ownerId, clerkToken: input.clerkToken, token, identity, isCurrent });
}

/** The platform keeps the phone while any of the owner's computers may still push to it. */
async function releasePlatformDevice(ownerId: string, clerkToken: RequestToken, token: string): Promise<void> {
  try {
    if (await hasHostedDeliveryTargets(ownerId)) return;
  } catch (error: unknown) {
    // Without the ledger, keep the registration: computers name the phones they push to.
    console.warn("[mobile] Push delivery targets unavailable", error instanceof Error ? error.name : "UnknownError");
    return;
  }
  await unregisterPlatformPushDevice({ ownerId, clerkToken, token });
}

/** Sign-out removes this phone from the platform while the owner's Clerk session still works. */
export async function unregisterPlatformPushDelivery(input: { ownerId: string; clerkToken: RequestToken }): Promise<void> {
  const token = await SecureStore.getItemAsync(PUSH_TOKEN_KEY) ?? await SecureStore.getItemAsync(PUSH_IDENTITY_KEY);
  if (token) await unregisterPlatformPushDevice({ ...input, token });
}

/** Refresh delivery for an existing consent; the server makes the final check. */
export async function refreshPushNotifications(input: PushRegistrationSession, isCurrent = () => true): Promise<boolean> {
  const isDeliveryCurrent = notificationDeliveryGuard();
  const canRegister = () => isCurrent() && isDeliveryCurrent();
  if (!canRegister()) return false;
  const identity = await pushIdentity();
  if (!canRegister()) return false;
  const token = await readExpoPushIdentity();
  const delivery = await prepareDelivery(input, canRegister);
  if (!delivery?.isCurrent()) return false;
  await SecureStore.setItemAsync(PUSH_TOKEN_KEY, token);
  if (!delivery.isCurrent()) return false;
  const registered = await refreshPushRegistration({
    ...input, clerkToken: delivery.clerkToken, identity, expoPushToken: token, platform: Platform.OS,
  });
  if (registered) registerWithPlatform(input, token, identity, delivery.isCurrent);
  return registered;
}

export async function disablePushNotifications(input: PushRegistrationSession): Promise<void> {
  const token = await pushIdentity();
  const cached = await SecureStore.getItemAsync(PUSH_TOKEN_KEY);
  await updatePushRegistration({
    clerkToken: input.clerkToken,
    gatewayUrl: input.gatewayUrl,
    expoPushToken: token,
    platform: Platform.OS,
    enabled: false,
    ...(cached && cached !== token ? { deliveryToken: cached } : {}),
  });
  // The explicit opt-out removed the current computer's delivery.
  if (input.ownerId) {
    await confirmHostedDeliveryDetached(input.ownerId, input.gatewayUrl);
    void releasePlatformDevice(input.ownerId, input.clerkToken, cached ?? token);
  }
}


export async function unregisterPushDelivery(input: PushRegistrationSession & { signal: AbortSignal }): Promise<boolean> {
  const identity = await SecureStore.getItemAsync(PUSH_IDENTITY_KEY);
  const cached = await SecureStore.getItemAsync(PUSH_TOKEN_KEY);
  const retained = identity ?? cached;
  if (!retained || input.signal.aborted) return false;
  return unregisterPushRegistration({
    ...input,
    identity: retained,
    deliveryToken: cached && cached !== retained ? cached : undefined,
  });
}
