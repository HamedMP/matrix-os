import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";

import { DevicePushSettings } from "../components/settings/DevicePushSettings";
import { NativeNotificationSync } from "../components/NativeNotificationSync";
import { GatewayClient } from "../lib/gateway-client";
import { beginNotificationScope } from "../lib/notifications/native-state";
import { signOutWithNotifications } from "../lib/notifications/sign-out";
import { enablePushNotifications } from "../lib/push";
import { queuePushChange, syncPushRegistration } from "../lib/push-registration-sync";
import { useNotificationComputer } from "../lib/use-notification-computer";
import { jsonResponse } from "./mobile-shell-test-utils";

const GATEWAY = "https://app.matrix-os.com/vm/alice";
const SETTINGS = GATEWAY + "/api/push/register";
const STATUS = GATEWAY + "/api/push/status";
const TOKEN = "ExponentPushToken[test-device]";
const SESSION = { ownerId: "user_A", gatewayUrl: GATEWAY, clerkToken: "clerk-a" };
const SCOPE_KEY = "matrix_os_native_notification_scope";
const mockClerk = { isLoaded: true, isSignedIn: true, userId: SESSION.ownerId };
const mockComputer = { url: GATEWAY, client: { getAuthToken: jest.fn(async () => SESSION.clerkToken) } };
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => mockClerk }));
jest.mock("@/app/_layout", () => ({
  useGateway: () => ({ client: mockComputer.client, gateway: { url: mockComputer.url, name: "Computer" } }),
}));
jest.mock("@/lib/queries/use-active-gateway", () => ({
  useActiveGateway: () => ({ computer: null, gatewayUrl: null }),
}));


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
      nativeOwnerId: SESSION.ownerId, url: GATEWAY, key: "user_A:alice", name: "Main Computer", address: GATEWAY,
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

describe("a pending Settings save across native foreground and scope changes", () => {
  let appStateChange: (state: AppStateStatus) => void;
  let previousState: typeof AppState.currentState;

  beforeEach(() => {
    mockClerk.userId = SESSION.ownerId;
    mockComputer.url = GATEWAY;
    mockComputer.client.getAuthToken.mockResolvedValue(SESSION.clerkToken);
    previousState = AppState.currentState;
    AppState.currentState = "active";
    jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
      appStateChange = (state) => { AppState.currentState = state; listener(state); };
      return { remove: jest.fn() };
    });
  });
  afterEach(() => { AppState.currentState = previousState; });

  function computerFor(session: { ownerId?: string; gatewayUrl: string; clerkToken: string } = SESSION) {
    return {
      url: session.gatewayUrl, key: mockClerk.userId + ":" + session.gatewayUrl, name: "Computer", address: session.gatewayUrl,
      nativeOwnerId: mockClerk.userId,
      session: async () => session, client: new GatewayClient(session.gatewayUrl, session.clerkToken),
    };
  }
  function settings(computer = computerFor()) {
    return <><NativeNotificationSync /><DevicePushSettings computer={computer} /></>;
  }
  function SelectedDeviceSettings() {
    return <DevicePushSettings computer={useNotificationComputer()} />;
  }
  const pushSwitch = () => screen.getByRole("switch", { name: "Push notifications" });
  const switchState = () => pushSwitch().props.accessibilityState;
  const statusCalls = () => fetchRequest.mock.calls.filter(([url]) => url === STATUS);

  async function returnToSameComputer() {
    await act(async () => {
      appStateChange("background");
      appStateChange("active");
    });
    await waitFor(() => expect(fetchRequest.mock.calls.filter(([url]) => String(url).includes("/api/notifications"))).toHaveLength(2));
  }

  it.each([true, false])("reloads the authoritative consent after a foreground overlaps saving enabled=%s", async (enabled) => {
    let saved = !enabled;
    const save = deferred<void>();
    fetchRequest.mockImplementation(async (url, init) => {
      if (url === STATUS) return jsonResponse({ enabled: saved, registered: saved });
      if (url === SETTINGS && init?.method === (enabled ? "POST" : "DELETE")) {
        await save.promise;
        saved = enabled;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ handle: "alice", runtimeSlot: "primary", notifications: [], badge: 0, nextCursor: null });
    });
    render(settings());
    await waitFor(() => expect(switchState()).toMatchObject({ checked: !enabled, disabled: false }));
    fireEvent.press(pushSwitch());
    await waitFor(() => expect(fetchRequest).toHaveBeenCalledWith(
      SETTINGS, expect.objectContaining({ method: enabled ? "POST" : "DELETE" }),
    ));
    await returnToSameComputer();
    await act(async () => save.resolve());

    await waitFor(() => expect(switchState()).toMatchObject({ checked: enabled, disabled: false }));
    expect(statusCalls()).toHaveLength(2);
  });

  it("recovers a signed-in owner's save on the selected custom gateway", async () => {
    const custom = { gatewayUrl: "https://matrix.example.test", clerkToken: SESSION.clerkToken };
    mockComputer.url = custom.gatewayUrl;
    let saved = false;
    const save = deferred<void>();
    fetchRequest.mockImplementation(async (url, init) => {
      if (url === custom.gatewayUrl + "/api/push/status") return jsonResponse({ enabled: saved, registered: saved });
      if (url === custom.gatewayUrl + "/api/push/register" && init?.method === "POST") {
        await save.promise;
        saved = true;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ handle: "custom-computer", notifications: [], badge: 0, nextCursor: null });
    });
    render(<><NativeNotificationSync /><SelectedDeviceSettings /></>);
    await waitFor(() => expect(switchState()).toMatchObject({ checked: false, disabled: false }));
    fireEvent.press(pushSwitch());
    await waitFor(() => expect(fetchRequest).toHaveBeenCalledWith(
      custom.gatewayUrl + "/api/push/register", expect.objectContaining({ method: "POST" }),
    ));
    await returnToSameComputer();
    await act(async () => save.resolve());

    await waitFor(() => expect(switchState()).toMatchObject({ checked: true, disabled: false }));
    expect(fetchRequest.mock.calls.filter(([url]) => url === custom.gatewayUrl + "/api/push/status")).toHaveLength(2);
  });

  it("does not recover the old computer's save while the native binding switches accounts", async () => {
    const save = deferred<Response>();
    const incoming = { ownerId: "user_B", gatewayUrl: "https://app.matrix-os.com/vm/bob", clerkToken: "clerk-b" };
    fetchRequest.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/api/push/status")) return jsonResponse({ enabled: false, registered: false });
      if (url === SETTINGS && init?.method === "POST") return save.promise;
      return jsonResponse({
        handle: String(url).includes("/vm/bob/") ? "bob" : "alice", runtimeSlot: "primary",
        notifications: [], badge: 0, nextCursor: null,
      });
    });
    const outgoing = computerFor();
    const view = render(settings(outgoing));
    await waitFor(() => expect(switchState()).toMatchObject({ checked: false, disabled: false }));
    fireEvent.press(pushSwitch());
    await waitFor(() => expect(fetchRequest).toHaveBeenCalledWith(SETTINGS, expect.objectContaining({ method: "POST" })));

    mockClerk.userId = incoming.ownerId;
    mockComputer.url = incoming.gatewayUrl;
    mockComputer.client.getAuthToken.mockResolvedValue(incoming.clerkToken);
    // The Settings observer can still hold the old computer while the native scope updates.
    view.rerender(settings(outgoing));
    await waitFor(() => expect(fetchRequest).toHaveBeenCalledWith(
      incoming.gatewayUrl + "/api/notifications?state=open&limit=100", expect.anything(),
    ));
    await act(async () => save.resolve(jsonResponse({ ok: true })));
    await waitFor(() => expect(switchState()).toMatchObject({ checked: false, disabled: false }));
    expect(statusCalls()).toHaveLength(1);

    view.rerender(settings(computerFor(incoming)));
    await waitFor(() => expect(fetchRequest).toHaveBeenCalledWith(incoming.gatewayUrl + "/api/push/status", expect.anything()));
    await waitFor(() => expect(switchState()).toMatchObject({ checked: false, disabled: false }));
    expect(statusCalls()).toHaveLength(1);
  });

  it("recovers a later enable after an earlier opt-out finishes ahead of it", async () => {
    const earlierOff = deferred<Response>();
    const laterEnable = deferred<Response>();
    fetchRequest.mockImplementation(async (url, init) => {
      if (url === STATUS) {
        const enabled = statusCalls().length > 1;
        return jsonResponse({ enabled, registered: enabled });
      }
      if (url === SETTINGS) return init?.method === "DELETE" ? earlierOff.promise : laterEnable.promise;
      return jsonResponse({ handle: "alice", runtimeSlot: "primary", notifications: [], badge: 0, nextCursor: null });
    });
    render(settings());
    await waitFor(() => expect(switchState()).toMatchObject({ checked: false, disabled: false }));
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({
      granted: false, status: "denied", canAskAgain: false,
    } as Notifications.NotificationPermissionsStatus);
    const olderSync = syncPushRegistration({ ...SESSION, scopeKey: computerFor().key });
    await waitFor(() => expect(fetchRequest).toHaveBeenCalledWith(SETTINGS, expect.objectContaining({ method: "DELETE" })));
    fireEvent.press(pushSwitch());
    await act(async () => {
      earlierOff.resolve(jsonResponse({ ok: true }));
      await expect(olderSync).resolves.toBe("denied");
    });
    await waitFor(() => expect(fetchRequest).toHaveBeenCalledWith(SETTINGS, expect.objectContaining({ method: "POST" })));
    await returnToSameComputer();
    await act(async () => laterEnable.resolve(jsonResponse({ ok: true })));

    await waitFor(() => expect(switchState()).toMatchObject({ checked: true, disabled: false }));
    expect(statusCalls()).toHaveLength(3);
  });

  it("keeps a newer confirmed opt-out when a foreground recovery returns an older status", async () => {
    const save = deferred<Response>();
    const recovery = deferred<Response>();
    fetchRequest.mockImplementation(async (url, init) => {
      if (url === STATUS) {
        const count = statusCalls().length;
        if (count === 2) return recovery.promise;
        return jsonResponse({ enabled: count !== 1, registered: count !== 1 });
      }
      if (url === SETTINGS) return init?.method === "POST" ? save.promise : jsonResponse({ ok: true });
      return jsonResponse({ handle: "alice", runtimeSlot: "primary", notifications: [], badge: 0, nextCursor: null });
    });
    render(settings());
    await waitFor(() => expect(switchState()).toMatchObject({ checked: false, disabled: false }));
    fireEvent.press(pushSwitch());
    await waitFor(() => expect(fetchRequest).toHaveBeenCalledWith(SETTINGS, expect.objectContaining({ method: "POST" })));
    await returnToSameComputer();
    await act(async () => save.resolve(jsonResponse({ ok: true })));
    await waitFor(() => expect(statusCalls()).toHaveLength(2));

    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({
      granted: false, status: "denied", canAskAgain: false,
    } as Notifications.NotificationPermissionsStatus);
    await act(async () => {
      await expect(syncPushRegistration({ ...SESSION, scopeKey: computerFor().key })).resolves.toBe("denied");
    });
    expect(switchState()).toMatchObject({ checked: false, disabled: false });
    await act(async () => recovery.resolve(jsonResponse({ enabled: true, registered: true })));
    expect(switchState()).toMatchObject({ checked: false, disabled: false });
  });
});
