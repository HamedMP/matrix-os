import { applyLiveNotificationBadge } from "@/lib/notifications/native-state";
import { act, render, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";

import { NativeNotificationSync } from "../components/NativeNotificationSync";
import { disablePushNotifications, enablePushNotifications } from "../lib/push";
import { syncPushRegistration } from "../lib/push-registration-sync";
import { signOutWithNotifications } from "../lib/notifications/sign-out";
import { jsonResponse } from "./mobile-shell-test-utils";

const ALICE = "https://app.matrix-os.com/vm/alice";
const BOB = "https://app.matrix-os.com/vm/bob?runtime=preview-1";
const EVENT = "0b4f2f3c-6a1e-4d55-9a57-2f1d1c3b5e7a";
const OPEN = "0b4f2f3c-6a1e-4d55-9a57-2f1d1c3b5e7b";
const ARRIVING = "0b4f2f3c-6a1e-4d55-9a57-2f1d1c3b5e7c";
const SCOPE_KEY = "matrix_os_native_notification_scope";
const mockClerk = { isLoaded: true, isSignedIn: true, userId: "user_A" };
const mockComputer = { url: ALICE, client: { getAuthToken: jest.fn(async () => "clerk-a") } };
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => mockClerk }));
jest.mock("@/lib/use-notification-computer", () => ({ useNotificationComputer: () => mockComputer }));

let stored: Record<string, string>;
let presented: Notifications.Notification[];
let appStateChange: (state: AppStateStatus) => void;
let request: jest.SpiedFunction<typeof fetch>;
let oldAppState: typeof AppState.currentState;
const notifications = jest.mocked(Notifications);
const tasks = jest.mocked(TaskManager);

function alert(handle: string, notificationId: string, identifier: string, runtimeSlot: string | null = handle === "bob" ? "preview-1" : "primary") {
  return localNotification(identifier, {
    v: 1, handle, ...(runtimeSlot === null ? {} : { runtimeSlot }), notificationId, target: { type: "chat", chatId: "chat_old" },
  });
}
function localNotification(identifier: string, data: unknown) {
  return { request: { identifier, content: { data } } } as unknown as Notifications.Notification;
}

function openPage(handle: string, ids: string[], badge: number, nextCursor: string | null = null, runtimeSlot: string | null = handle === "bob" ? "preview-1" : "primary") {
  return jsonResponse({ handle, ...(runtimeSlot === null ? {} : { runtimeSlot }), notifications: ids.map((id) => ({ id })), badge, nextCursor });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => { resolve = finish; });
  return { promise, resolve };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockClerk.userId = "user_A";
  mockComputer.url = ALICE;
  mockComputer.client.getAuthToken.mockResolvedValue("clerk-a");
  presented = [
    alert("alice", EVENT, "ios-resolved"),
    alert("alice", OPEN, "ios-open"),
    alert("bob", EVENT, "ios-different-computer"),
    localNotification("ios-legacy", { handle: "alice", chatId: "chat_old" }),
  ];
  stored = {};
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => stored[key] ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { stored[key] = value; });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => { delete stored[key]; });
  notifications.getPresentedNotificationsAsync.mockImplementation(async () => [...presented]);
  notifications.getLastNotificationResponse.mockReturnValue(null);
  notifications.dismissNotificationAsync.mockImplementation(async (id) => {
    presented = presented.filter((notification) => notification.request.identifier !== id);
  });
  oldAppState = AppState.currentState;
  AppState.currentState = "active";
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateChange = (next) => { AppState.currentState = next; listener(next); };
    return { remove: jest.fn() };
  });
  notifications.getPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true, status: "granted" } as Notifications.NotificationPermissionsStatus);
  tasks.isAvailableAsync.mockResolvedValue(true);
  tasks.isTaskRegisteredAsync.mockResolvedValue(false);
  request = jest.spyOn(global, "fetch");
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => { AppState.currentState = oldAppState; jest.restoreAllMocks(); });

describe("the app foreground and account lifecycle", () => {
  it("waits for all pages and only clears observed, resolved alerts on the selected computer", async () => {
    const finalPage = deferred<Response>();
    request.mockResolvedValueOnce(openPage("alice", [], 5, "opaque / next")).mockReturnValueOnce(finalPage.promise);
    render(<NativeNotificationSync />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(request).toHaveBeenNthCalledWith(2,
      ALICE + "/api/notifications?state=open&limit=100&cursor=opaque+%2F+next",
      expect.objectContaining({ headers: { Authorization: "Bearer clerk-a" } }));
    expect(notifications.dismissNotificationAsync).not.toHaveBeenCalled();
    expect(notifications.setBadgeCountAsync).not.toHaveBeenCalled();

    presented.push(alert("alice", ARRIVING, "ios-new"));
    await act(async () => finalPage.resolve(openPage("alice", [OPEN], 2)));
    expect(notifications.dismissNotificationAsync).toHaveBeenCalledTimes(1);
    expect(notifications.dismissNotificationAsync).toHaveBeenCalledWith("ios-resolved");
    expect(presented.map(({ request }) => request.identifier))
      .toEqual(["ios-open", "ios-different-computer", "ios-legacy", "ios-new"]);
    expect(notifications.setBadgeCountAsync).toHaveBeenCalledWith(2);
    expect(notifications.registerTaskAsync).toHaveBeenCalledWith("matrix-os-dismiss-notifications");

    request.mockResolvedValueOnce(openPage("alice", [ARRIVING], 0));
    await act(async () => appStateChange("background"));
    await act(async () => appStateChange("active"));
    expect(notifications.dismissNotificationAsync).toHaveBeenLastCalledWith("ios-open");
    expect(notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(0);
  });

  it.each([
    ["an older gateway", jsonResponse({}, { status: 404, ok: false })],
    ["a transient server failure", jsonResponse({}, { status: 503, ok: false })],
    ["an invalid page", jsonResponse({ handle: "alice", notifications: [], nextCursor: null })],
    ["a different computer", openPage("bob", [], 2)],
    ["another slot of the same handle", openPage("alice", [], 2, null, "staging")],
    ["an omitted runtime slot", openPage("alice", [], 2, null, null)],
    ["a repeated cursor", openPage("alice", [], 2, "same")],
  ])("keeps alerts and the badge if pagination ends with %s", async (_reason, failedPage) => {
    request.mockResolvedValueOnce(openPage("alice", [], 2, "same")).mockResolvedValueOnce(failedPage);
    render(<NativeNotificationSync />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(notifications.dismissNotificationAsync).not.toHaveBeenCalled();
    expect(notifications.setBadgeCountAsync).not.toHaveBeenCalled();
  });

  it("keeps the live badge when an older foreground reconciliation finishes later", async () => {
    const page = deferred<Response>();
    request.mockReturnValueOnce(page.promise);
    render(<NativeNotificationSync />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

    await act(async () => { await applyLiveNotificationBadge(8, () => true); });
    await act(async () => page.resolve(openPage("alice", [OPEN], 2)));
    expect(notifications.setBadgeCountAsync.mock.calls).toEqual([[8]]);
    expect(notifications.dismissNotificationAsync).toHaveBeenCalledWith("ios-resolved");
  });

  it("updates a validated badge even when a native dismissal fails", async () => {
    notifications.dismissNotificationAsync.mockRejectedValueOnce(new Error("unavailable"));
    request.mockResolvedValueOnce(openPage("alice", [], 4));
    render(<NativeNotificationSync />);
    await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenCalledWith(4));
    expect(notifications.dismissNotificationAsync).toHaveBeenNthCalledWith(1, "ios-resolved");
    expect(notifications.dismissNotificationAsync).toHaveBeenNthCalledWith(2, "ios-open");
  });

  it("sets the badge but leaves alerts alone when a custom server claims a hosted handle", async () => {
    mockComputer.url = "https://matrix.example.test";
    request.mockResolvedValueOnce(openPage("alice", [], 6));
    render(<NativeNotificationSync />);
    await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenCalledWith(6));
    expect(notifications.dismissNotificationAsync).not.toHaveBeenCalled();
    expect(notifications.registerTaskAsync).not.toHaveBeenCalled();
  });

  it.each([
    ["a valid identity", "staging", ["ios-staging-alert"], [[4]]],
    ["a missing slot", null, [], []],
    ["a conflicting slot", "primary", [], []],
  ] as const)("reconciles same-handle staging only with %s", async (_test, feedSlot, expectedDismissals, expectedBadges) => {
    mockComputer.url = ALICE + "?runtime=staging";
    const primary = alert("alice", EVENT, "ios-primary-alert");
    const staging = alert("alice", EVENT, "ios-staging-alert", "staging");
    const ambiguous = alert("alice", ARRIVING, "ios-unslotted-alert", null);
    presented = [primary, staging, ambiguous];
    request.mockResolvedValueOnce(openPage("alice", [], 4, null, feedSlot));

    render(<NativeNotificationSync />);
    await waitFor(() => expect(request).toHaveBeenCalledWith(
      ALICE + "/api/notifications?runtime=staging&state=open&limit=100",
      expect.objectContaining({ headers: { Authorization: "Bearer clerk-a" } }),
    ));
    await act(async () => {});

    expect(notifications.dismissNotificationAsync.mock.calls.map(([id]) => id)).toEqual(expectedDismissals);
    expect(notifications.setBadgeCountAsync.mock.calls).toEqual(expectedBadges);
    expect(presented).toContain(primary);
    expect(presented).toContain(ambiguous);
  });

  it.each([
    ["a newer event", ARRIVING, "primary"],
    ["another runtime", EVENT, "staging"],
  ])("does not remove %s that replaced the same OS identifier", async (_replacement, notificationId, runtimeSlot) => {
    const page = deferred<Response>();
    request.mockReturnValueOnce(page.promise);
    render(<NativeNotificationSync />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    presented[0] = alert("alice", notificationId, "ios-resolved", runtimeSlot);
    await act(async () => page.resolve(openPage("alice", [OPEN], 1)));
    expect(notifications.dismissNotificationAsync).not.toHaveBeenCalled();
    expect(notifications.setBadgeCountAsync).toHaveBeenCalledWith(1);
  });

  it("ignores a former account's delayed reconciliation and preserves a replacement from the incoming account", async () => {
    const incoming = presented[2]!;
    presented = [...presented.slice(0, 2), presented[3]!];
    const oldPage = deferred<Response>();
    request.mockResolvedValueOnce(openPage("alice", [EVENT, OPEN], 4)).mockReturnValueOnce(oldPage.promise);
    const screen = render(<NativeNotificationSync />);
    await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenCalledWith(4));
    await act(async () => appStateChange("background"));
    await act(async () => appStateChange("active"));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    mockClerk.userId = "user_B";
    mockComputer.url = BOB;
    mockComputer.client.getAuthToken.mockResolvedValue("clerk-b");
    request.mockResolvedValueOnce(openPage("bob", [EVENT], 1));
    notifications.getPresentedNotificationsAsync.mockImplementationOnce(async () => {
      const previous = [...presented];
      presented.push(incoming);
      return previous;
    });
    screen.rerender(<NativeNotificationSync />);
    await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(1));
    await act(async () => oldPage.resolve(openPage("alice", [], 42)));

    expect(notifications.setBadgeCountAsync.mock.calls.map(([badge]) => badge)).toEqual([4, 0, 1]);
    expect(presented.map(({ request }) => request.identifier)).toEqual(["ios-legacy", "ios-different-computer"]);
    expect(request).toHaveBeenNthCalledWith(3, "https://app.matrix-os.com/vm/bob/api/notifications?runtime=preview-1&state=open&limit=100",
      expect.objectContaining({ headers: { Authorization: "Bearer clerk-b" } }));
  });
});

describe("private previews at an account boundary", () => {
  it.each(["sign-out", "account switch"])("clears a private alert from the first of nine enrolled runtimes on %s", async (boundary) => {
    const slots = ["primary", "preview-1", "preview-2", "preview-3", "preview-4",
      "preview-5", "preview-6", "preview-7", "preview-8"];
    const first = alert("alice", EVENT, "ios-evicted-first-runtime");
    const unmanaged = localNotification("ios-unmanaged", { category: "cron", chatId: "chat_other" });
    presented = [first, unmanaged];
    notifications.getLastNotificationResponse.mockReturnValue({
      notification: first, actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
    });
    notifications.getExpoPushTokenAsync.mockResolvedValue({ data: "ExponentPushToken[test-device]", type: "expo" });
    request.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/api/notifications")) {
        const slot = url.searchParams.get("runtime") ?? "primary";
        return url.pathname.startsWith("/vm/bob/")
          ? openPage("bob", [], 10)
          : openPage("alice", [EVENT], slots.indexOf(slot) + 1, null, slot);
      }
      if (init?.method === "DELETE") return jsonResponse({}, { status: 503, ok: false });
      return jsonResponse({ ok: true });
    });
    const mounted = render(<NativeNotificationSync />);
    for (const [index, slot] of slots.entries()) {
      if (index > 0) {
        mockComputer.url = ALICE + "?runtime=" + slot;
        mounted.rerender(<NativeNotificationSync />);
      }
      await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(index + 1));
      await enablePushNotifications({ ownerId: "user_A", clerkToken: "clerk-a", gatewayUrl: mockComputer.url });
    }
    expect(presented).toEqual([first, unmanaged]);
    expect(notifications.clearLastNotificationResponse).not.toHaveBeenCalled();

    if (boundary === "sign-out") {
      const signOut = jest.fn(async () => {});
      await signOutWithNotifications({ ownerId: "user_A", getToken: async () => "clerk-a", signOut });
      expect(signOut).toHaveBeenCalledTimes(1);
      const detachedSlots = request.mock.calls.filter(([, options]) => options?.method === "DELETE")
        .map(([url]) => new URL(String(url)).searchParams.get("runtime") ?? "primary");
      expect(detachedSlots.sort()).toEqual([...slots].sort());
    } else {
      mockClerk.userId = "user_B";
      mockComputer.url = BOB;
      mockComputer.client.getAuthToken.mockResolvedValue("clerk-b");
      mounted.rerender(<NativeNotificationSync />);
      await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(10));
    }
    expect(presented).toEqual([unmanaged]);
    expect(notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("preserves a replacement alert and tap that reuse the same native request identifier", async () => {
    stored[SCOPE_KEY] = JSON.stringify({ ownerId: "user_A", gatewayUrl: ALICE, knownHandles: ["alice"] });
    const previous = alert("alice", EVENT, "ios-reused", null);
    const replacement = alert("bob", ARRIVING, "ios-reused");
    presented = [replacement];
    notifications.getPresentedNotificationsAsync.mockResolvedValueOnce([previous]);
    const response = (notification: Notifications.Notification) => ({
      notification, actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
    });
    notifications.getLastNotificationResponse
      .mockReturnValueOnce(response(previous))
      .mockReturnValue(response(replacement));

    await signOutWithNotifications({ ownerId: "user_A", getToken: async () => null, signOut: async () => {} });
    expect(notifications.dismissNotificationAsync).not.toHaveBeenCalled();
    expect(notifications.clearLastNotificationResponse).not.toHaveBeenCalled();
    expect(presented).toEqual([replacement]);
  });

  it("cannot clear the current scope or its previews using an earlier account's sign-out callback", async () => {
    const currentScope = JSON.stringify({ ownerId: "user_B", gatewayUrl: BOB, knownRuntimes: [{ handle: "bob", runtimeSlot: "preview-1" }] });
    stored[SCOPE_KEY] = currentScope;
    const current = alert("bob", ARRIVING, "ios-current-account");
    presented = [current];

    await signOutWithNotifications({ ownerId: "user_A", getToken: async () => null, signOut: async () => {} });
    expect(notifications.dismissNotificationAsync).not.toHaveBeenCalled();
    expect(notifications.setBadgeCountAsync).not.toHaveBeenCalled();
    expect(stored[SCOPE_KEY]).toBe(currentScope);
    expect(presented).toEqual([current]);
  });
});

describe("the account sign-out action", () => {
  it("clears self-hosted notification state without a Clerk owner or hosted delivery detach", async () => {
    stored[SCOPE_KEY] = JSON.stringify({ ownerId: "self-hosted", gatewayUrl: "https://matrix.example.test" });
    presented = [alert("self-hosted", EVENT, "ios-self-hosted")];
    const getToken = jest.fn(async () => null);

    await signOutWithNotifications({ ownerId: null, getToken, signOut: async () => {} });

    expect(presented).toEqual([]);
    expect(stored[SCOPE_KEY]).toBeUndefined();
    expect(notifications.setBadgeCountAsync).toHaveBeenCalledWith(0);
    expect(getToken).not.toHaveBeenCalled();
  });


  it("detaches retained delivery with credentials before signing out without revoking consent", async () => {
    stored[SCOPE_KEY] = JSON.stringify({ ownerId: "user_A", gatewayUrl: ALICE, handle: "alice", knownHandles: ["alice"] });
    stored.matrix_os_push_identity = "private-retained-id";
    stored.matrix_os_expo_push_token = "ExponentPushToken[recent]";
    presented[0] = alert("alice", EVENT, "ios-resolved", null);
    presented[1] = alert("alice", OPEN, "ios-open", null);
    tasks.isTaskRegisteredAsync.mockResolvedValue(true);
    request.mockResolvedValueOnce(jsonResponse({ ok: true }));
    const signOut = jest.fn(async () => {});

    await signOutWithNotifications({ ownerId: "user_A", getToken: async () => "clerk-a", signOut });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(ALICE + "/api/push/register", expect.objectContaining({
      method: "DELETE",
      body: JSON.stringify({ mode: "unregister", token: "private-retained-id", deliveryToken: "ExponentPushToken[recent]" }),
      headers: { Authorization: "Bearer clerk-a", "Content-Type": "application/json" },
    }));
    expect(request.mock.invocationCallOrder[0]).toBeLessThan(signOut.mock.invocationCallOrder[0]);
    expect(stored[SCOPE_KEY]).toBeUndefined();
    expect(notifications.unregisterTaskAsync).toHaveBeenCalled();
    expect(notifications.setBadgeCountAsync).toHaveBeenCalledWith(0);
    expect(presented.map(({ request }) => request.identifier)).toEqual(["ios-legacy"]);
  });

  it("clears enrolled previews despite failed open feeds and a failed detach", async () => {
    request.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/api/notifications")) return jsonResponse({}, { status: 503, ok: false });
      if (path.endsWith("/api/push/status")) return jsonResponse({ enabled: true, registered: false });
      if (init?.method === "DELETE" && path.startsWith("/vm/alice/")) return jsonResponse({}, { status: 503, ok: false });
      if (JSON.parse(String(init?.body)).mode === "refresh") return jsonResponse({ ok: true, registered: true });
      return jsonResponse({ ok: true });
    });
    const signOut = jest.fn(async () => {});
    const clerkToken = "clerk-a";
    const ownerId = "user_A";
    const mockDeviceToken = "ExponentPushToken[scope-a11]";
    notifications.getExpoPushTokenAsync.mockResolvedValue({ data: mockDeviceToken, type: "expo" });
    const mobile = render(<NativeNotificationSync />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await enablePushNotifications({ ownerId, clerkToken, gatewayUrl: ALICE });

    mockComputer.url = BOB;
    mobile.rerender(<NativeNotificationSync />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    await expect(syncPushRegistration({ ownerId, clerkToken, gatewayUrl: BOB })).resolves.toBe("registered");

    const olderEnrolledAlert = alert("alice", OPEN, "ios-older-enrolled", null);
    presented.push(olderEnrolledAlert, alert("other-computer", EVENT, "ios-untracked-managed-alert"),
      alert("alice", EVENT, "ios-unenrolled-slot", "staging"));
    notifications.getLastNotificationResponse.mockReturnValue({
      notification: olderEnrolledAlert, actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
    });

    await signOutWithNotifications({ ownerId, getToken: async () => clerkToken, signOut });
    const deletes = request.mock.calls.filter(([, options]) => options?.method === "DELETE");
    expect(deletes.map(([url]) => url).sort()).toEqual([
      ALICE + "/api/push/register",
      "https://app.matrix-os.com/vm/bob/api/push/register?runtime=preview-1",
    ]);
    expect(deletes.map(([, options]) => JSON.parse(String(options?.body)))).toEqual([
      { mode: "unregister", token: mockDeviceToken }, { mode: "unregister", token: mockDeviceToken },
    ]);
    expect(presented.map(({ request }) => request.identifier)).toEqual(["ios-legacy"]);
    expect(notifications.clearLastNotificationResponse).toHaveBeenCalled();
    expect(notifications.dismissNotificationAsync.mock.invocationCallOrder[0]).toBeLessThan(signOut.mock.invocationCallOrder[0]);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalledWith(
      SCOPE_KEY, expect.stringContaining(mockDeviceToken), expect.anything(),
    );
  });

  it("sweeps a preview and saved tap delivered while consent-preserving unregister is in flight", async () => {
    stored[SCOPE_KEY] = JSON.stringify({ ownerId: "user_A", gatewayUrl: ALICE, knownGateways: [ALICE] });
    stored.matrix_os_push_identity = "private-retained-id";
    const unregister = deferred<Response>();
    request.mockReturnValueOnce(unregister.promise);
    const latePreview = alert("alice", ARRIVING, "ios-during-unregister");
    const signOut = jest.fn(async () => {});
    const pending = signOutWithNotifications({ ownerId: "user_A", getToken: async () => "clerk-a", signOut });

    await waitFor(() => expect(request).toHaveBeenCalledWith(
      ALICE + "/api/push/register", expect.objectContaining({ method: "DELETE", body: expect.stringContaining('"unregister"') }),
    ));
    const ownerWhileUnregistering = stored[SCOPE_KEY];
    expect(signOut).not.toHaveBeenCalled();
    await expect(enablePushNotifications({ ownerId: "user_A", gatewayUrl: ALICE, clerkToken: "clerk-a" })).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    presented.push(latePreview);
    notifications.getLastNotificationResponse.mockReturnValue({
      notification: latePreview, actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
    });
    unregister.resolve(jsonResponse({ ok: true }));
    await pending;

    expect(presented.map(({ request }) => request.identifier)).toEqual(["ios-legacy"]);
    expect(notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    expect(notifications.dismissNotificationAsync.mock.invocationCallOrder.at(-1)).toBeLessThan(signOut.mock.invocationCallOrder[0]);
    expect(ownerWhileUnregistering).toContain('"ownerId":"user_A"');
    expect(stored[SCOPE_KEY]).toBeUndefined();
  });

  it.each([400, 404, 204, 503])("retains a detach obligation after HTTP %s, across a new authenticated scope", async (status) => {
    stored[SCOPE_KEY] = JSON.stringify({ ownerId: "user_A", gatewayUrl: ALICE, knownGateways: [ALICE] });
    stored.matrix_os_push_identity = "private-retained-id";
    request.mockResolvedValueOnce(jsonResponse({}, { status, ok: status === 204 }));
    const signOut = jest.fn(async () => {});
    const input = { ownerId: "user_A", getToken: async () => "clerk-a", signOut };
    await signOutWithNotifications(input);

    mockComputer.url = BOB;
    request.mockResolvedValueOnce(openPage("bob", [], 1)).mockResolvedValueOnce(jsonResponse({ ok: true }));
    const mounted = render(<NativeNotificationSync />);
    await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(1));
    mounted.unmount();
    await signOutWithNotifications(input);

    request.mockResolvedValueOnce(openPage("bob", [], 2));
    render(<NativeNotificationSync />);
    await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(2));
    await signOutWithNotifications(input);
    const deletes = request.mock.calls.filter(([, options]) => options?.method === "DELETE");
    expect(deletes.map(([url]) => url)).toEqual([ALICE + "/api/push/register", ALICE + "/api/push/register"]);
    expect(deletes.every(([, options]) => JSON.parse(String(options?.body)).mode === "unregister")).toBe(true);
    expect(signOut).toHaveBeenCalledTimes(3);
  });

  it("keeps detach obligations account-scoped when a new account starts while unregister is pending", async () => {
    request.mockResolvedValueOnce(openPage("alice", [EVENT, OPEN], 2));
    const mounted = render(<NativeNotificationSync />);
    await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(2));
    const active = { ownerId: "user_A", clerkToken: "clerk-a", gatewayUrl: ALICE };
    notifications.getExpoPushTokenAsync.mockResolvedValue({ data: "ExponentPushToken[test-device]", type: "expo" });
    request.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await enablePushNotifications(active);

    const detach = deferred<Response>();
    request.mockReturnValueOnce(detach.promise);
    const outgoingSignOut = jest.fn(async () => {});
    const outgoing = signOutWithNotifications({ ownerId: "user_A", getToken: async () => "clerk-a", signOut: outgoingSignOut });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    mockClerk.userId = "user_B";
    mockComputer.url = BOB;
    mockComputer.client.getAuthToken.mockResolvedValue("clerk-b");
    request.mockResolvedValueOnce(openPage("bob", [], 4));
    mounted.rerender(<NativeNotificationSync />);
    await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(4));
    const incoming = alert("bob", ARRIVING, "ios-incoming");
    presented.push(incoming);
    const response = { notification: incoming, actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER };
    notifications.getLastNotificationResponse.mockReturnValue(response);

    detach.resolve(jsonResponse({ ok: true }));
    await outgoing;

    expect(outgoingSignOut).not.toHaveBeenCalled();
    expect(presented).toContain(incoming);
    expect(notifications.clearLastNotificationResponse).not.toHaveBeenCalled();
    expect(stored[SCOPE_KEY]).toContain('"ownerId":"user_B"');
  });

  it("refuses an untracked enrollment at capacity and admits it after a confirmed explicit opt-out", async () => {
    const slots = ["primary", ...Array.from({ length: 20 }, (_, index) => "preview-" + (index + 1))];
    request.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (!init?.method || init.method === "GET") {
        const slot = url.searchParams.get("runtime") ?? "primary";
        return openPage("alice", [], slots.indexOf(slot) + 1, null, slot);
      }
      return jsonResponse({ ok: true });
    });
    notifications.getExpoPushTokenAsync.mockResolvedValue({ data: "ExponentPushToken[test-device]", type: "expo" });
    const mounted = render(<NativeNotificationSync />);
    const session = { ownerId: "user_A", clerkToken: "clerk-a", gatewayUrl: ALICE };
    async function select(index: number) {
      mockComputer.url = index === 0 ? ALICE : ALICE + "?runtime=" + slots[index];
      mounted.rerender(<NativeNotificationSync />);
      await waitFor(() => expect(notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(index + 1));
      return { ...session, gatewayUrl: mockComputer.url };
    }
    for (let index = 0; index < 20; index += 1) await enablePushNotifications(await select(index));
    const next = await select(20);
    await expect(enablePushNotifications(next)).rejects.toThrow("Push registration is unavailable");
    expect(request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(20);

    await disablePushNotifications(await select(0));
    await enablePushNotifications(await select(20));
    await signOutWithNotifications({ ownerId: "user_A", getToken: async () => "clerk-a", signOut: async () => {} });
    const detachedSlots = request.mock.calls.filter(([, options]) =>
      options?.method === "DELETE" && JSON.parse(String(options.body)).mode === "unregister",
    ).map(([url]) => new URL(String(url)).searchParams.get("runtime"));
    expect(detachedSlots.sort()).toEqual(slots.slice(1).sort());
  });

  it("does not enroll an old account after its device token arrives in another scope", async () => {
    request.mockResolvedValue(jsonResponse({}, { status: 503, ok: false }));
    const currentToken = deferred<Notifications.ExpoPushToken>();
    notifications.getExpoPushTokenAsync.mockReturnValueOnce(currentToken.promise);
    const mobile = render(<NativeNotificationSync />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const old = { ownerId: "user_A", clerkToken: "clerk-a", gatewayUrl: ALICE };
    const pending = Promise.allSettled([enablePushNotifications(old)]);
    await waitFor(() => expect(notifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(1));

    mockClerk.userId = "user_B";
    mockComputer.url = BOB;
    mobile.rerender(<NativeNotificationSync />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    currentToken.resolve({ data: "ExponentPushToken[old-account]", type: "expo" });
    expect((await pending)[0]?.status).toBe("rejected");
    expect(request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(0);
    expect(stored[SCOPE_KEY]).not.toContain(ALICE);
    expect(stored.matrix_os_expo_push_token).toBeUndefined();
  });

  it("makes both callers wait for a single device detach and Clerk sign-out", async () => {
    stored[SCOPE_KEY] = JSON.stringify({ ownerId: "user_A", gatewayUrl: ALICE, handle: "alice", knownHandles: ["alice"] });
    stored.matrix_os_push_identity = "private-retained-id";
    request.mockResolvedValueOnce(jsonResponse({ ok: true }));
    const release = deferred<void>();
    const signOut = jest.fn(() => release.promise);
    const input = { ownerId: "user_A", getToken: async () => "clerk-a", signOut };
    const first = signOutWithNotifications(input);
    const secondFinished = jest.fn();
    const second = signOutWithNotifications(input).then(secondFinished);

    try {
      await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
      expect(request).toHaveBeenCalledTimes(1);
      expect(secondFinished).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await Promise.all([first, second]);
    }
    expect(secondFinished).toHaveBeenCalledTimes(1);
  });

  it("shares a Clerk failure with concurrent callers and permits a later retry", async () => {
    const signOut = jest.fn().mockRejectedValueOnce(new Error("Clerk sign-out failed")).mockResolvedValueOnce(undefined);
    const input = { ownerId: "user_A", getToken: async () => "clerk-a", signOut };
    const results = await Promise.allSettled([signOutWithNotifications(input), signOutWithNotifications(input)]);

    expect(results.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(signOut).toHaveBeenCalledTimes(1);
    await expect(signOutWithNotifications(input)).resolves.toBeUndefined();
    expect(signOut).toHaveBeenCalledTimes(2);
  });

  it("still clears the local scope and signs out if the gateway lacks unregister support", async () => {
    stored[SCOPE_KEY] = JSON.stringify({ ownerId: "user_A", gatewayUrl: ALICE, handle: "alice", knownHandles: ["alice"] });
    stored.matrix_os_push_identity = "private-retained-id";
    request.mockResolvedValueOnce(jsonResponse({}, { status: 400, ok: false }));
    const signOut = jest.fn(async () => {});

    await signOutWithNotifications({ ownerId: "user_A", getToken: async () => "clerk-a", signOut });

    expect(request).toHaveBeenCalledTimes(1);
    expect(stored[SCOPE_KEY]).toBeUndefined();
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
