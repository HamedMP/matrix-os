import * as Application from "expo-application";
import { Platform } from "react-native";

import { formatAuthorizationHeader } from "@/lib/authorization";
import { HOSTED_GATEWAY_URL } from "@/lib/hosted-origin";
import { createRequestTimeout, resolveRequestToken, type RequestToken } from "@/lib/requests/http";

/*
 * Spec 652 C2: next to each Matrix Cloud computer, the phone registers its
 * Expo token and push identity with the platform, which relays computers'
 * pushes from C4. Registering here never turns pushes on or off: a computer
 * still names the phones that get each relayed push. Every call is best
 * effort. A failure is logged without the token and retried by the next
 * registration (launch, foreground or the switch).
 */

const EXPO_PUSH_TOKEN = /^ExponentPushToken\[[A-Za-z0-9_-]{16,64}\]$/;
const MAX_IDENTITY_LENGTH = 512;
const MAX_APP_VERSION_LENGTH = 32;
// The label computers give the phone app in their own device lists.
const DEVICE_LABEL = "Mobile app";
const REQUEST_TIMEOUT_MS = 10_000;
const LOOPBACK_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}$/;

/**
 * The platform API origin. A development bundle may name a platform on this
 * machine (for local testing); release bundles always use the hosted origin.
 */
export function resolvePlatformApiOrigin(development: boolean, override: string | undefined): string {
  return development && override && LOOPBACK_ORIGIN.test(override) ? override : HOSTED_GATEWAY_URL;
}

// Expo substitutes this public setting into the bundle at build time.
const PUSH_DEVICES_URL = `${resolvePlatformApiOrigin(__DEV__, process.env.EXPO_PUBLIC_MATRIX_DEV_PLATFORM_ORIGIN)}/api/push/devices`;

interface PlatformDeviceOwner {
  ownerId: string;
  /** The owner's Clerk session, which the platform accepts. */
  clerkToken: RequestToken;
}

type PlatformDeviceChange =
  | PlatformDeviceOwner & { action: "register"; token: string; identity: string; isCurrent: () => boolean }
  | PlatformDeviceOwner & { action: "unregister"; token: string };

interface Slot {
  change: PlatformDeviceChange;
  key: string;
  done: Promise<void>;
  finish: () => void;
}

// One call at a time: the call on its way, and the latest change waiting behind it.
let running: Slot | null = null;
let waiting: Slot | null = null;

function changeKey(change: PlatformDeviceChange): string {
  return JSON.stringify([change.action, change.ownerId, change.token, change.action === "register" ? change.identity : null]);
}

function slot(change: PlatformDeviceChange, key: string): Slot {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  return { change, key, done, finish };
}

function isPhone(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}

function body(change: PlatformDeviceChange): string {
  if (change.action === "unregister") return JSON.stringify({ token: change.token });
  const appVersion = Application.nativeApplicationVersion?.slice(0, MAX_APP_VERSION_LENGTH);
  return JSON.stringify({
    kind: "expo", token: change.token, identity: change.identity, platform: Platform.OS, label: DEVICE_LABEL,
    ...(appVersion ? { appVersion } : {}),
  });
}

/** Never rejects: true once the platform accepted the change. */
async function send(change: PlatformDeviceChange): Promise<boolean> {
  const isCurrent = () => change.action === "unregister" || change.isCurrent();
  try {
    if (!isCurrent()) return false;
    const bearer = await resolveRequestToken(change.clerkToken, "Platform push device unavailable.");
    if (!isCurrent()) return false;
    const timeout = createRequestTimeout(REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(PUSH_DEVICES_URL, {
        method: change.action === "register" ? "POST" : "DELETE",
        headers: { Authorization: formatAuthorizationHeader(bearer)!, "Content-Type": "application/json" },
        body: body(change),
        signal: timeout.signal,
      });
      if (response.ok) return true;
      console.warn("[mobile] Platform push device update unavailable", change.action, response.status);
    } finally {
      timeout.cancel();
    }
  } catch (error: unknown) {
    console.warn("[mobile] Platform push device update unavailable", change.action,
      error instanceof Error ? error.name : "UnknownError");
  }
  return false;
}

async function drain(): Promise<void> {
  // The change the previous call made, when it succeeded: asked for again, it needs no second call.
  let madeKey: string | null = null;
  while (waiting) {
    const next: Slot = waiting;
    waiting = null;
    running = next;
    try {
      const ok: boolean = madeKey === next.key || await send(next.change);
      madeKey = ok ? next.key : null;
    } finally {
      running = null;
      next.finish();
    }
  }
}

function schedule(change: PlatformDeviceChange): Promise<void> {
  const key = changeKey(change);
  if (running?.key === key && !waiting) return running.done;
  if (waiting) {
    // Only the latest wish matters for this phone's one token.
    waiting.change = change;
    waiting.key = key;
    return waiting.done;
  }
  const queued = slot(change, key);
  waiting = queued;
  if (!running) void drain();
  return queued.done;
}

/** Registers this phone with the platform. Resolves once settled; never rejects. */
export function registerPlatformPushDevice(
  input: PlatformDeviceOwner & { token: string; identity: string; isCurrent: () => boolean },
): Promise<void> {
  const { identity, token } = input;
  if (!isPhone() || !EXPO_PUSH_TOKEN.test(token) || identity.length === 0 || identity.length > MAX_IDENTITY_LENGTH
    || !input.isCurrent()) {
    return Promise.resolve();
  }
  return schedule({ action: "register", ...input });
}

/** Removes this phone's token from the platform. Resolves once settled; never rejects. */
export function unregisterPlatformPushDevice(input: PlatformDeviceOwner & { token: string }): Promise<void> {
  if (!isPhone() || !EXPO_PUSH_TOKEN.test(input.token)) return Promise.resolve();
  return schedule({ action: "unregister", ...input });
}
