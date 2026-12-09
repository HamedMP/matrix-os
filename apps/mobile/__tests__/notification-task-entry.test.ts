import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";

const mockTaskDefinedAtRouterEntry = jest.fn();
jest.mock("@/lib/unistyles", () => ({}));
jest.mock("expo-router/entry", () => {
  mockTaskDefinedAtRouterEntry(jest.requireMock("expo-task-manager").defineTask.mock.calls.length);
  return {};
});
jest.mock("@/lib/native-callback-target", () => ({ nativeBuildTargetMatches: () => true }));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn() }));
jest.mock("expo-notifications", () => ({
  getPresentedNotificationsAsync: jest.fn(),
  dismissNotificationAsync: jest.fn(),
  setBadgeCountAsync: jest.fn(),
  BackgroundNotificationTaskResult: { NewData: 0, NoData: 1, Failed: 2 },
}));

const EVENT = "0b4f2f3c-6a1e-4d55-9a57-2f1d1c3b5e7a";
const OTHER_EVENT = "0b4f2f3c-6a1e-4d55-9a57-2f1d1c3b5e7b";

function presented(handle: string, id: string, osId: string, runtimeSlot = "primary"): Notifications.Notification {
  return { request: { identifier: osId, content: {
    data: { v: 1, handle, runtimeSlot, notificationId: id, target: { type: "chat", chatId: "chat_tapped" } },
  } } } as unknown as Notifications.Notification;
}

describe("Native Mobile's actual Expo headless entry", () => {
  beforeAll(() => { require("../index"); });

  beforeEach(() => {
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(JSON.stringify({
      ownerId: "user_abc", gatewayUrl: "https://app.matrix-os.com/vm/alice", knownRuntimes: [{ handle: "alice", runtimeSlot: "primary" }],
    }));
    jest.mocked(Notifications.getPresentedNotificationsAsync).mockResolvedValue([
      presented("alice", EVENT, "ios-native-1"),
      presented("bob", EVENT, "ios-native-2"),
      presented("alice", OTHER_EVENT, "ios-native-3"),
      presented("alice", EVENT, "ios-staging", "staging"),
    ]);
    jest.mocked(Notifications.dismissNotificationAsync).mockClear().mockResolvedValue();
    jest.mocked(Notifications.setBadgeCountAsync).mockClear().mockResolvedValue(true);
  });

  it("defines the dismiss and push-action tasks before Expo Router loads", () => {
    expect(mockTaskDefinedAtRouterEntry).toHaveBeenCalledWith(2);
    expect(jest.mocked(TaskManager.defineTask).mock.calls.map(([name]) => name)[1]).toBe("matrix-mobile-action-response");
  });

  it("dismisses only this computer's matching OS notification from an Expo APNs envelope", async () => {
    // The dismiss task is defined first (index.js), then the push-action task.
    expect(TaskManager.defineTask).toHaveBeenCalledTimes(2);
    const [taskName, execute] = jest.mocked(TaskManager.defineTask).mock.calls[0];
    await execute({ error: null, executionInfo: { eventId: "received", taskName }, data: {
      notification: null,
      data: { dataString: JSON.stringify({ v: 1, type: "dismiss", handle: "alice", runtimeSlot: "primary", notificationIds: [EVENT], badge: 3 }) },
      aps: { "content-available": 1 },
    } });
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledTimes(1);
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith("ios-native-1");
    expect(Notifications.setBadgeCountAsync).not.toHaveBeenCalled();
  });

  it.each([
    ["a same-handle runtime without an account binding", { v: 1, type: "dismiss", handle: "alice", runtimeSlot: "staging", notificationIds: [EVENT], badge: 0 }],
    ["an older message with an ambiguous runtime", { v: 1, type: "dismiss", handle: "alice", notificationIds: [EVENT], badge: 0 }],
    ["a different computer", { v: 1, type: "dismiss", handle: "bob", runtimeSlot: "primary", notificationIds: [EVENT], badge: 0 }],
    ["malformed ids", { v: 1, type: "dismiss", handle: "alice", runtimeSlot: "primary", notificationIds: ["ios-native-1"], badge: 0 }],
    ["a visible alert", { v: 1, handle: "alice", notificationId: EVENT, target: { type: "chat", chatId: "chat_tapped" } }],
  ])("fails closed for %s", async (_scenario, message) => {
    const [taskName, execute] = jest.mocked(TaskManager.defineTask).mock.calls[0];
    await execute({ error: null, executionInfo: { eventId: "ignored", taskName }, data: {
      notification: null, data: { dataString: JSON.stringify(message) },
    } });
    expect(Notifications.dismissNotificationAsync).not.toHaveBeenCalled();
    expect(Notifications.setBadgeCountAsync).not.toHaveBeenCalled();
  });

  it("clears an exact alert from another authenticated hosted computer of the same account", async () => {
    jest.mocked(SecureStore.getItemAsync).mockResolvedValue(JSON.stringify({
      ownerId: "user_abc", gatewayUrl: "https://app.matrix-os.com/vm/alice", knownRuntimes: [{ handle: "alice", runtimeSlot: "primary" }, { handle: "bob", runtimeSlot: "primary" }],
    }));
    const [taskName, execute] = jest.mocked(TaskManager.defineTask).mock.calls[0];
    await execute({ error: null, executionInfo: { eventId: "received", taskName }, data: {
      notification: null,
      data: { v: 1, type: "dismiss", handle: "bob", runtimeSlot: "primary", notificationIds: [EVENT], badge: 5 },
    } });
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledTimes(1);
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith("ios-native-2");
    expect(Notifications.setBadgeCountAsync).not.toHaveBeenCalled();
  });

  it.each(["removed", "replaced"])("cannot apply a delayed dismiss after the account binding is %s", async (change) => {
    const original = {
      ownerId: "user_abc", gatewayUrl: "https://app.matrix-os.com/vm/alice", knownRuntimes: [{ handle: "alice", runtimeSlot: "primary" }],
    };
    const next = change === "removed" ? null : JSON.stringify({ ...original, ownerId: "user_other" });
    jest.mocked(SecureStore.getItemAsync).mockResolvedValueOnce(JSON.stringify(original)).mockResolvedValueOnce(next);
    const [taskName, execute] = jest.mocked(TaskManager.defineTask).mock.calls[0];
    await execute({ error: null, executionInfo: { eventId: "ignored", taskName }, data: {
      notification: null,
      data: { v: 1, type: "dismiss", handle: "alice", runtimeSlot: "primary", notificationIds: [EVENT], badge: 3 },
    } });
    expect(Notifications.dismissNotificationAsync).not.toHaveBeenCalled();
  });
});
