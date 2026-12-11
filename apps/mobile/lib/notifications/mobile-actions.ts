import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { getRandomValues } from "expo-crypto";
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import {
  MOBILE_APPROVAL_CATEGORY,
  MobileActionResultSchema,
  PushApprovalPayloadSchema,
  mobileActionProofMessage,
  type MobileActionDecision,
  type MobileActionResult,
  type MobileCapability,
  type PushApprovalPayload,
} from "@matrix-os/contracts/mobile";
import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";

import { formatAuthorizationHeader } from "@/lib/authorization";
import { createRequestTimeout } from "@/lib/requests/http";
import { HOSTED_GATEWAY_URL } from "@/lib/storage";

/**
 * Approve and Deny from a push (spec 2794 MB-I7, §6). The phone holds a
 * 32-byte device secret (Keychain/Keystore, wiped at sign-out), registers it
 * once per computer, and signs each action with HMAC-SHA256 so a leaked push
 * payload alone cannot decide anything.
 */
export const DEVICE_SECRET_KEY = "matrix.mobile.device-secret.v1";
export const PUSH_DELIVERY_TOKEN_KEY = "matrix_os_expo_push_token";
export const MOBILE_ACTION_TIMEOUT_MS = 10_000;
/**
 * Approve/Deny need the device unlock check. Expo's Android action builder
 * does not apply isAuthenticationRequired, so Android gets plain pushes until
 * its native path enforces it; the empty list also clears an older grant.
 */
export function appCapabilities(os: string = Platform.OS): readonly MobileCapability[] {
  return os === "ios" ? ["actions_v1"] : [];
}
export const ACTION_IDS = { approve: "approve", deny: "deny", open: "open" } as const;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = globalThis.atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function sha256HexOf(value: string): string {
  return bytesToHex(sha256(utf8ToBytes(value)));
}

/** proof = HMAC-SHA256(secret, tokenHash‖decision‖clientRequestId‖issuedAt), base64url. Matches the gateway. */
export function deviceProof(secretBase64Url: string, token: string, decision: MobileActionDecision, clientRequestId: string, issuedAt: number): string {
  const message = mobileActionProofMessage(sha256HexOf(token), decision, clientRequestId, issuedAt);
  return toBase64Url(hmac(sha256, fromBase64Url(secretBase64Url), utf8ToBytes(message)));
}

// Bumped by every clear: a registration that started before sign-out never writes a secret back.
let secretGeneration = 0;

/** The secret, created when missing; null when sign-out cleared it since `generation` was read. */
export async function ensureDeviceSecret(generation: number = secretGeneration): Promise<string | null> {
  const existing = await SecureStore.getItemAsync(DEVICE_SECRET_KEY);
  if (generation !== secretGeneration) return null;
  if (existing && /^[A-Za-z0-9_-]{43}$/.test(existing)) return existing;
  const secret = toBase64Url(getRandomValues(new Uint8Array(32)));
  await SecureStore.setItemAsync(DEVICE_SECRET_KEY, secret);
  if (generation !== secretGeneration) {
    // Sign-out cleared it while this write was in flight: remove what this call wrote.
    await SecureStore.deleteItemAsync(DEVICE_SECRET_KEY);
    return null;
  }
  return secret;
}

/** Sign-out wipes the secret (spec 2794 §6); the next sign-in registers a new one. */
export async function clearDeviceSecret(): Promise<void> {
  secretGeneration += 1;
  await SecureStore.deleteItemAsync(DEVICE_SECRET_KEY);
}

/**
 * The category with Approve and Deny (device authentication) and Open in Matrix
 * (M4.11). Approve and Deny open the app: a terminated iOS app has no
 * background path for action responses, and the startup responder sends them.
 */
export async function ensureMobileActionCategory(): Promise<void> {
  await Notifications.setNotificationCategoryAsync(MOBILE_APPROVAL_CATEGORY, [
    { identifier: ACTION_IDS.deny, buttonTitle: "Deny", options: { opensAppToForeground: true, isDestructive: true, isAuthenticationRequired: true } },
    { identifier: ACTION_IDS.approve, buttonTitle: "Approve", options: { opensAppToForeground: true, isAuthenticationRequired: true } },
    { identifier: ACTION_IDS.open, buttonTitle: "Open in Matrix", options: { opensAppToForeground: true } },
  ]);
}

/**
 * Tells a computer what this phone can do and hands it the device secret.
 * Returns false when the computer has no mobile API yet (older bundle: plain pushes).
 */
export async function registerMobileCapabilities(input: {
  gatewayUrl: string;
  clerkToken: string | (() => Promise<string | null>);
  fetchImpl?: typeof fetch;
  /** False once sign-out started or the screen left: nothing is created or sent after that. */
  isCurrent?: () => boolean;
}): Promise<boolean> {
  const isCurrent = input.isCurrent ?? (() => true);
  const generation = secretGeneration;
  const pushToken = await SecureStore.getItemAsync(PUSH_DELIVERY_TOKEN_KEY);
  if (!pushToken) return false;
  // The session first: a late call after sign-out must not create a secret that sign-out removed.
  const bearer = typeof input.clerkToken === "string" ? input.clerkToken : await input.clerkToken();
  const authorization = formatAuthorizationHeader(bearer ?? undefined);
  if (!authorization || !isCurrent()) return false;
  const secret = await ensureDeviceSecret(generation);
  if (!secret || !isCurrent()) return false;
  const url = gatewayPath(input.gatewayUrl, "/api/mobile/devices/capabilities");
  const timeout = createRequestTimeout(MOBILE_ACTION_TIMEOUT_MS);
  try {
    const response = await (input.fetchImpl ?? fetch)(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: authorization },
      body: JSON.stringify({ pushTokenHash: sha256HexOf(pushToken), capabilities: appCapabilities(), appBuild: "studio-v2", deviceSecret: secret }),
      signal: timeout.signal,
    });
    return response.ok;
  } finally {
    timeout.cancel();
  }
}

function gatewayPath(gatewayUrl: string, path: string): string {
  const url = new URL(gatewayUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${path}`;
  return url.toString();
}

export interface PushActionData {
  handle: string;
  runtimeSlot: string | null;
  action: PushApprovalPayload;
}

/** Reads the `mobileAction` block and the computer it came from; anything else is not actionable. */
export function parsePushAction(data: unknown): PushActionData | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const action = PushApprovalPayloadSchema.safeParse(record.mobileAction);
  const handle = MatrixComputerHandleSchema.safeParse(record.handle);
  if (!action.success || !handle.success) return null;
  const slot = record.runtimeSlot === undefined ? null : MatrixComputerRuntimeSlotSchema.safeParse(record.runtimeSlot);
  if (slot && !slot.success) return null;
  return { handle: handle.data, runtimeSlot: slot ? slot.data : null, action: action.data };
}

/** `https://app.matrix-os.com/vm/<handle>/api/mobile/actions`, reachable without a fresh Clerk session. */
export function mobileActionUrl(handle: string, runtimeSlot: string | null): string {
  const query = runtimeSlot && runtimeSlot !== "primary" ? `?runtime=${encodeURIComponent(runtimeSlot)}` : "";
  return `${HOSTED_GATEWAY_URL}/vm/${encodeURIComponent(handle)}/api/mobile/actions${query}`;
}

function newClientRequestId(): string {
  const bytes = getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type SubmitOutcome = MobileActionResult | { result: "failed" };

/** Sends the decision with its proof. Never throws: a failure becomes "failed" for the local notice. */
export async function submitPushAction(data: PushActionData, decision: MobileActionDecision, options: { fetchImpl?: typeof fetch; now?: () => number } = {}): Promise<SubmitOutcome> {
  const timeout = createRequestTimeout(MOBILE_ACTION_TIMEOUT_MS);
  try {
    const secret = await SecureStore.getItemAsync(DEVICE_SECRET_KEY);
    if (!secret) return { result: "failed" };
    const issuedAt = (options.now ?? Date.now)();
    const clientRequestId = newClientRequestId();
    const token = data.action.actionToken;
    const response = await (options.fetchImpl ?? fetch)(mobileActionUrl(data.handle, data.runtimeSlot), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, decision, clientRequestId, issuedAt, proof: deviceProof(secret, token, decision, clientRequestId, issuedAt) }),
      signal: timeout.signal,
    });
    if (!response.ok) return { result: "failed" };
    const parsed = MobileActionResultSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : { result: "failed" };
  } catch (error: unknown) {
    console.warn("[mobile] push action failed", error instanceof Error ? `${error.name} ${error.message}` : typeof error);
    return { result: "failed" };
  } finally {
    timeout.cancel();
  }
}

/** What the phone says after an action (M4.11): only failures and surprises get a notice. */
export function outcomeNotice(outcome: SubmitOutcome): string | null {
  if (outcome.result === "applied") return null;
  if (outcome.result === "already_decided") {
    return outcome.decision ? `Already answered elsewhere · ${outcome.decision === "approve" ? "Approved" : "Denied"}` : "Already answered elsewhere";
  }
  if (outcome.result === "expired") return "This request expired. Open Matrix to answer it.";
  if (outcome.result === "changed") return "This request changed. Open the Inbox to look again.";
  return "Couldn't apply. Open Matrix.";
}

export async function postLocalNotice(message: string): Promise<void> {
  await Notifications.scheduleNotificationAsync({ content: { title: "Matrix", body: message }, trigger: null });
}

/** The background task that answers Approve/Deny while no screen is mounted (app closed). */
export const MOBILE_ACTION_TASK_NAME = "matrix-mobile-action-response";

const MAX_HANDLED_ACTIONS = 64;
const handledActions: string[] = [];

/** True the first time this runtime sees a notification's action (listener and task share it). */
function firstHandling(key: string): boolean {
  if (handledActions.includes(key)) return false;
  handledActions.push(key);
  if (handledActions.length > MAX_HANDLED_ACTIONS) handledActions.shift();
  return true;
}

function releaseHandling(key: string): void {
  const index = handledActions.indexOf(key);
  if (index >= 0) handledActions.splice(index, 1);
}

interface ActionResponse {
  actionIdentifier: string;
  notification: { request: { identifier: string; content: { data: unknown } } };
}

export function isActionResponse(value: unknown): value is ActionResponse {
  if (typeof value !== "object" || value === null || !("actionIdentifier" in value) || !("notification" in value)) return false;
  const { actionIdentifier, notification } = value as { actionIdentifier: unknown; notification: unknown };
  return typeof actionIdentifier === "string" && typeof notification === "object" && notification !== null
    && typeof (notification as { request?: { identifier?: unknown } }).request?.identifier === "string";
}

/**
 * Answers Approve or Deny from a notification response, from the foreground
 * listener or the background task. The gateway applies a token once, so a
 * second delivery is harmless; this only avoids a second notice.
 */
export async function answerPushAction(
  response: ActionResponse,
  options: { fetchImpl?: typeof fetch; onOutcome?: (outcome: SubmitOutcome) => void; os?: string } = {},
): Promise<"submitted" | "open" | "skipped"> {
  const id = response.actionIdentifier;
  if (id !== ACTION_IDS.approve && id !== ACTION_IDS.deny && id !== ACTION_IDS.open) return "skipped";
  if (!firstHandling(`${response.notification.request.identifier}:${id}`)) return "skipped";
  const data = parsePushAction(response.notification.request.content.data);
  if (id === ACTION_IDS.open || !data) return "open";
  // Android's action path does not enforce the unlock check: an older notification's
  // Approve/Deny is never signed there; the app opens the Inbox instead.
  if ((options.os ?? Platform.OS) !== "ios") return "open";
  const outcome = await submitPushAction(data, id === ACTION_IDS.approve ? "approve" : "deny", { fetchImpl: options.fetchImpl });
  // Not delivered (offline, 503): the same button may be pressed again. The gateway applies a token once.
  if (outcome.result === "failed") releaseHandling(`${response.notification.request.identifier}:${id}`);
  options.onOutcome?.(outcome);
  const notice = outcomeNotice(outcome);
  if (!notice) return "submitted";
  try {
    await postLocalNotice(notice);
    return "submitted";
  } catch (error: unknown) {
    // No notice can say what happened: the app opens the Inbox, where the answer can be given again.
    console.warn("[mobile] action notice unavailable", error instanceof Error ? error.name : typeof error);
    return "open";
  }
}

/** Lets action responses reach the background task (best effort: older builds lack the module). */
export async function registerMobileActionTask(): Promise<void> {
  try {
    await Notifications.registerTaskAsync(MOBILE_ACTION_TASK_NAME);
  } catch (error: unknown) {
    console.warn("[mobile] push action task unavailable", error instanceof Error ? error.name : typeof error);
  }
}
