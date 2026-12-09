import { act, render } from "@testing-library/react-native";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("../../lib/analytics", () => ({ capture: jest.fn() }));
let mockFlag: () => Promise<boolean> = async () => false;
let mockStudio = true;
const mockAccountListeners = new Set<() => void>();
jest.mock("../../lib/ws17-flags", () => ({
  resolveWs17SubFlag: () => mockFlag(),
  resolveStudioV2Mobile: async () => mockStudio,
  onWs17FlagIdentityChange: (listener: () => void) => {
    mockAccountListeners.add(listener);
    return () => mockAccountListeners.delete(listener);
  },
}));
const mockAnswer = jest.fn(async (_response: unknown, _options?: unknown) => "submitted" as const);
jest.mock("../../lib/notifications/mobile-actions", () => ({
  ...jest.requireActual("../../lib/notifications/mobile-actions"),
  answerPushAction: (response: unknown, options: unknown) => mockAnswer(response, options),
  ensureMobileActionCategory: async () => undefined,
  registerMobileActionTask: async () => undefined,
}));

import { MobileActionResponder } from "../../components/MobileActionResponder";

const launch = {
  actionIdentifier: "approve",
  notification: { request: { identifier: "n-cold", content: { data: { v: 1, notificationId: "n", handle: "alice", runtimeSlot: "primary", mobileAction: { v: 1, approvalId: "apr_1", revision: 1, actionToken: "A".repeat(43), diffLines: 1 } } } } },
};
const tap = { ...launch, notification: { request: { ...launch.notification.request, identifier: "n-warm" } } };

const flush = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
const notifications = () => jest.requireMock("expo-notifications");

beforeEach(() => {
  mockPush.mockClear();
  mockAnswer.mockClear();
  mockStudio = true;
  notifications().scheduleNotificationAsync.mockClear();
  notifications().clearLastNotificationResponse.mockClear();
  notifications().addNotificationResponseReceivedListener.mockClear();
  notifications().getLastNotificationResponse.mockReturnValue(launch);
});

describe("an iOS cold start from Approve (Codex run 2 P1)", () => {
  it("opens the fallback Inbox even when the device cannot display a notice", async () => {
    mockFlag = async () => false;
    notifications().scheduleNotificationAsync.mockRejectedValueOnce(new Error("unavailable"));
    render(<MobileActionResponder />);
    await flush();
    expect(mockPush).toHaveBeenCalledWith("/inbox");
    expect(mockAnswer).not.toHaveBeenCalled();
    expect(notifications().clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("never drops the answer silently when the push-action flag is not on: it says so and opens the Inbox", async () => {
    mockFlag = async () => false;
    render(<MobileActionResponder />);
    await flush();
    expect(notifications().scheduleNotificationAsync).toHaveBeenCalledWith(expect.objectContaining({
      content: expect.objectContaining({ body: "Your answer wasn't sent. Open the Inbox to answer it." }),
    }));
    expect(mockPush).toHaveBeenCalledWith("/inbox");
  });
});

describe("push actions follow the signed-in account (Codex run 4 P1-1)", () => {
  it("reads the flag again after an account change and never answers with the previous account's assignment", async () => {
    notifications().getLastNotificationResponse.mockReturnValue(null);
    mockFlag = async () => true;
    render(<MobileActionResponder />);
    await flush();
    mockFlag = async () => false;
    await act(async () => { for (const listener of [...mockAccountListeners]) listener(); });
    await flush();
    const listener = notifications().addNotificationResponseReceivedListener.mock.calls[0][0];
    act(() => { listener(tap); });
    await flush();
    expect(mockAnswer).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith("/inbox");
  });
});

describe("an action tap during startup (Codex run 3 P1-1)", () => {
  it("listens before the flag resolves, so a tap in that window is answered once it does", async () => {
    notifications().getLastNotificationResponse.mockReturnValue(null);
    let resolveFlag: (value: boolean) => void = () => undefined;
    mockFlag = () => new Promise((resolve) => { resolveFlag = resolve; });
    render(<MobileActionResponder />);
    expect(notifications().addNotificationResponseReceivedListener).toHaveBeenCalledTimes(1);
    const listener = notifications().addNotificationResponseReceivedListener.mock.calls[0][0];
    act(() => { listener(tap); });
    expect(mockAnswer).not.toHaveBeenCalled();
    await act(async () => { resolveFlag(true); });
    await flush();
    expect(mockAnswer).toHaveBeenCalledTimes(1);
    expect(mockAnswer.mock.calls[0]![0]).toBe(tap);
  });

  it("answers a response that arrives both as the launch and through the listener once, and clears it", async () => {
    mockFlag = async () => true;
    render(<MobileActionResponder />);
    const listener = notifications().addNotificationResponseReceivedListener.mock.calls[0][0];
    act(() => { listener(launch); });
    await flush();
    expect(mockAnswer).toHaveBeenCalledTimes(1);
    // Handled once: the next launch does not answer it again.
    expect(notifications().clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("does not clear a newer response it did not handle", async () => {
    mockFlag = async () => true;
    render(<MobileActionResponder />);
    notifications().getLastNotificationResponse.mockReturnValue({ ...launch, actionIdentifier: "expo.modules.notifications.actions.DEFAULT", notification: { request: { identifier: "n-other", content: { data: {} } } } });
    await flush();
    expect(mockAnswer).toHaveBeenCalledTimes(1);
    expect(notifications().clearLastNotificationResponse).not.toHaveBeenCalled();
  });

  it("lets the same button try again after a send that failed, but not while one is in flight (Greptile #4217)", async () => {
    notifications().getLastNotificationResponse.mockReturnValue(null);
    mockFlag = async () => true;
    let finish: () => void = () => undefined;
    mockAnswer.mockImplementationOnce(async (_response: unknown, options?: unknown) => {
      await new Promise<void>((resolve) => { finish = resolve; });
      (options as { onOutcome: (outcome: { result: string }) => void }).onOutcome({ result: "failed" });
      return "submitted" as const;
    });
    render(<MobileActionResponder />);
    await flush();
    const listener = notifications().addNotificationResponseReceivedListener.mock.calls[0][0];
    act(() => { listener(tap); listener(tap); });
    expect(mockAnswer).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    await flush();
    act(() => { listener(tap); });
    await flush();
    expect(mockAnswer).toHaveBeenCalledTimes(2);
  });

  it("tells the user once when a disabled action arrives twice, and opens a screen that exists without Studio", async () => {
    mockFlag = async () => false;
    mockStudio = false;
    render(<MobileActionResponder />);
    const listener = notifications().addNotificationResponseReceivedListener.mock.calls[0][0];
    act(() => { listener(launch); });
    await flush();
    expect(notifications().scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    expect(notifications().scheduleNotificationAsync).toHaveBeenCalledWith(expect.objectContaining({
      content: expect.objectContaining({ body: "Your answer wasn't sent. Open Matrix to answer it." }),
    }));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/(drawer)");
    expect(mockAnswer).not.toHaveBeenCalled();
    expect(notifications().clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });
});
