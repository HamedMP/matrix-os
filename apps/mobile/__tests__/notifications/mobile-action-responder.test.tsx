import { act, render } from "@testing-library/react-native";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("../../lib/analytics", () => ({ capture: jest.fn() }));
let mockFlag = false;
jest.mock("../../lib/ws17-flags", () => ({ resolveWs17SubFlag: async () => mockFlag }));

import { MobileActionResponder } from "../../components/MobileActionResponder";

const launch = {
  actionIdentifier: "approve",
  notification: { request: { identifier: "n-cold", content: { data: { v: 1, notificationId: "n", handle: "alice", runtimeSlot: "primary", mobileAction: { v: 1, approvalId: "apr_1", revision: 1, actionToken: "A".repeat(43), diffLines: 1 } } } } },
};

describe("an iOS cold start from Approve (Codex run 2 P1)", () => {
  beforeEach(() => {
    mockPush.mockClear();
    const notifications = jest.requireMock("expo-notifications");
    notifications.scheduleNotificationAsync.mockClear();
    notifications.getLastNotificationResponse.mockReturnValue(launch);
  });

  it("never drops the answer silently when the push-action flag is not on: it says so and opens the Inbox", async () => {
    mockFlag = false;
    render(<MobileActionResponder />);
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const notifications = jest.requireMock("expo-notifications");
    expect(notifications.scheduleNotificationAsync).toHaveBeenCalledWith(expect.objectContaining({
      content: expect.objectContaining({ body: "Your answer wasn't sent. Open the Inbox to answer it." }),
    }));
    expect(mockPush).toHaveBeenCalledWith("/inbox");
  });
});
