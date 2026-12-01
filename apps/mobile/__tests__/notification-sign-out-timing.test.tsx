import { act, render, waitFor } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";

import { DevicePushSettings } from "../components/settings/DevicePushSettings";
import { GatewayClient } from "../lib/gateway-client";
import { beginNotificationScope } from "../lib/notifications/native-state";
import { signOutWithNotifications } from "../lib/notifications/sign-out";
import { enablePushNotifications } from "../lib/push";
import { queuePushChange, syncPushRegistration } from "../lib/push-registration-sync";
import { jsonResponse } from "./mobile-shell-test-utils";

const GATEWAY = "https://app.matrix-os.com/vm/alice";
const SETTINGS = GATEWAY + "/api/push/register";
const STATUS = GATEWAY + "/api/push/status";
const TOKEN = "ExponentPushToken[test-device]";
const SESSION = { ownerId: "user_A", gatewayUrl: GATEWAY, clerkToken: "clerk-a" };
const SCOPE_KEY = "matrix_os_native_notification_scope";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function wakeResponse(): Response {
  const body = { runtimeState: "waking" };
  return {
    ...jsonResponse(body, { status: 503, ok: false }),
    headers: { get: (name: string) => name.toLowerCase() === "retry-after" ? "1" : null },
    clone: () => ({ text: async () => JSON.stringify(body) }),
  } as unknown as Response;
}

function waitForNetwork(signal: AbortSignal | undefined, milliseconds: number, response: Response): Promise<Response> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(response), milliseconds);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

let fetchRequest: jest.SpiedFunction<typeof fetch>;
let signOut: jest.Mock<Promise<void>, []>;
let stored: Record<string, string>;
const startSignOut = () => signOutWithNotifications({ ownerId: SESSION.ownerId, signOut, getToken: async () => SESSION.clerkToken });

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(Math, "random").mockReturnValue(0);
  jest.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), milliseconds);
    return controller.signal;
  });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  stored = {
    [SCOPE_KEY]: JSON.stringify({ ownerId: SESSION.ownerId, gatewayUrl: GATEWAY, knownGateways: [GATEWAY] }),
    matrix_os_push_identity: TOKEN,
    matrix_os_expo_push_token: TOKEN,
  };
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => stored[key] ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { stored[key] = value; });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => { delete stored[key]; });
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(
    { granted: true, status: "granted" } as Notifications.NotificationPermissionsStatus,
  );
  jest.mocked(Notifications.getExpoPushTokenAsync).mockResolvedValue({ data: TOKEN, type: "expo" });
  jest.mocked(Notifications.getPresentedNotificationsAsync).mockResolvedValue([]);
  fetchRequest = jest.spyOn(globalThis, "fetch");
  signOut = jest.fn(async () => {});
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function unregisterCalls() {
  return fetchRequest.mock.calls.filter(([url, init]) => url === SETTINGS
    && init?.method === "DELETE" && JSON.parse(String(init.body)).mode === "unregister");
}

it.each(["settings", "foreground sync"])("unregisters while a %s status read is still pending", async (source) => {
  fetchRequest.mockImplementation(async (url, init) => {
    if (url === STATUS) return waitForNetwork(init?.signal ?? undefined, 12_000, jsonResponse({ enabled: true, registered: true }));
    return jsonResponse({ ok: true });
  });
  const sync = source === "foreground sync" ? syncPushRegistration(SESSION) : null;
  if (source === "settings") {
    render(<DevicePushSettings computer={{
      ...SESSION, url: GATEWAY, key: "user_A:alice", name: "Main Computer", address: GATEWAY,
      session: async () => SESSION, client: new GatewayClient(GATEWAY, SESSION.clerkToken),
    }} />);
  }

  await waitFor(() => expect(fetchRequest.mock.calls.some(([url]) => url === STATUS)).toBe(true));
  const pending = startSignOut();
  await act(async () => { await jest.advanceTimersByTimeAsync(9_000); });
  const detachedBeforeStatus = unregisterCalls().length;
  const signedOutBeforeStatus = signOut.mock.calls.length;
  await act(async () => { await jest.advanceTimersByTimeAsync(4_000); });
  await pending;
  if (sync) await expect(sync).resolves.toBe("off");

  expect(detachedBeforeStatus).toBe(1);
  expect(signedOutBeforeStatus).toBe(1);
  expect(fetchRequest.mock.calls.every(([url, init]) => url === STATUS || init?.method === "DELETE")).toBe(true);
});

it("keeps a stale foreground status response from changing consent after an account switch", async () => {
  const status = deferred<Response>();
  fetchRequest.mockReturnValueOnce(status.promise).mockResolvedValue(jsonResponse({ ok: true }));
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(
    { granted: false, status: "denied", canAskAgain: false } as Notifications.NotificationPermissionsStatus,
  );
  const sync = syncPushRegistration(SESSION);
  await waitFor(() => expect(fetchRequest.mock.calls.some(([url]) => url === STATUS)).toBe(true));
  await beginNotificationScope("user_B", "https://app.matrix-os.com/vm/bob").ready;
  status.resolve(jsonResponse({ enabled: true, registered: true }));

  await expect(sync).resolves.toBe("off");
  expect(fetchRequest.mock.calls.map(([url]) => url)).toEqual([STATUS]);
});

it("retries a confirmed wake after the platform has waited more than ten seconds", async () => {
  fetchRequest.mockImplementationOnce(async (_url, init) => waitForNetwork(init?.signal ?? undefined, 10_200, wakeResponse()))
    .mockResolvedValueOnce(jsonResponse({ ok: true }));
  const pending = startSignOut();
  await jest.advanceTimersByTimeAsync(10_500);
  expect(unregisterCalls()).toHaveLength(1);
  await jest.advanceTimersByTimeAsync(2_000);
  await pending;

  expect(unregisterCalls()).toHaveLength(2);
  expect(signOut).toHaveBeenCalledTimes(1);
});

it("bounds a timed-out detach retry and retains the target for the next sign-out", async () => {
  fetchRequest.mockImplementation(async (_url, init) => waitForNetwork(init?.signal ?? undefined, 60_000, jsonResponse({ ok: true })));
  const pending = startSignOut();
  await jest.advanceTimersByTimeAsync(16_000);
  const retryCount = unregisterCalls().length;
  await jest.advanceTimersByTimeAsync(15_000);
  await pending;
  expect(retryCount).toBe(2);
  expect(unregisterCalls()).toHaveLength(2);
  expect(signOut).toHaveBeenCalledTimes(1);

  fetchRequest.mockResolvedValueOnce(jsonResponse({ ok: true }));
  await startSignOut();
  expect(unregisterCalls()).toHaveLength(3);
  expect(signOut).toHaveBeenCalledTimes(2);
});

it.each(["settles", "stays unresolved"])("keeps detach behind a real enable write that %s", async (outcome) => {
  const enableReply = deferred<Response>();
  fetchRequest.mockImplementation(async (_url, init) => init?.method === "POST" ? enableReply.promise : jsonResponse({ ok: true }));
  const enable = queuePushChange(() => enablePushNotifications(SESSION));
  await waitFor(() => expect(fetchRequest.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));

  const pending = startSignOut();
  await jest.advanceTimersByTimeAsync(12_000);
  const signedOutWhileWriting = signOut.mock.calls.length;
  if (outcome === "stays unresolved") {
    await jest.advanceTimersByTimeAsync(34_000);
    await pending;
    const detachesBeforeEnableSettled = unregisterCalls().length;
    enableReply.resolve(jsonResponse({ ok: true }));
    await enable;
    await queuePushChange(async () => {});
    expect(detachesBeforeEnableSettled).toBe(0);
    expect(unregisterCalls()).toHaveLength(0);
    await startSignOut();
  } else {
    enableReply.resolve(jsonResponse({ ok: true }));
    await enable;
    await pending;
  }

  expect(signedOutWhileWriting).toBe(0);
  expect(unregisterCalls()).toHaveLength(1);
});

it("finishes local sign-out at the wake deadline while protecting the next enrollment from a late detach", async () => {
  const detachReply = deferred<Response>();
  fetchRequest.mockReturnValueOnce(detachReply.promise).mockResolvedValue(jsonResponse({ ok: true }));
  const leaving = startSignOut();
  await jest.advanceTimersByTimeAsync(31_000);
  await leaving;
  expect(signOut).toHaveBeenCalledTimes(1);

  await beginNotificationScope(SESSION.ownerId, GATEWAY).ready;
  const enable = queuePushChange(() => enablePushNotifications(SESSION));
  await jest.advanceTimersByTimeAsync(0);
  const startedBeforeDetachSettled = fetchRequest.mock.calls.some(([, init]) => init?.method === "POST");
  detachReply.resolve(jsonResponse({ ok: true }));
  await enable;

  expect(startedBeforeDetachSettled).toBe(false);
  expect(fetchRequest.mock.calls.map(([, init]) => init?.method)).toEqual(["DELETE", "POST"]);
});
