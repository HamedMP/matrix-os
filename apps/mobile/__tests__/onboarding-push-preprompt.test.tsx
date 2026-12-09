import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";

import { PushPromptHost } from "../components/onboarding/PushPromptHost";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
const mockStore = new Map<string, string>();
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockStore.get(key) ?? null,
    setItem: async (key: string, value: string) => { mockStore.set(key, value); },
  },
}));

function permissions(status: { granted: boolean; status: string; canAskAgain?: boolean }, request = { granted: true }) {
  const notifications = jest.requireMock("expo-notifications");
  notifications.getPermissionsAsync.mockImplementation(async () => status);
  notifications.requestPermissionsAsync.mockReset();
  notifications.requestPermissionsAsync.mockImplementation(async () => request);
}

describe("push pre-prompt at the value moment (M1.12, MB-A7)", () => {
  beforeEach(() => {
    mockStore.clear();
    mockPush.mockClear();
  });
  afterEach(cleanup);

  it("does not show before the first agent ran", async () => {
    permissions({ granted: false, status: "undetermined" });
    render(<PushPromptHost agentStarted={false} needsYouNow={false} />);
    await act(async () => undefined);
    expect(screen.queryByTestId("push-preprompt")).toBeNull();
  });

  it("shows after the first agent, and the system alert follows only Allow", async () => {
    permissions({ granted: false, status: "undetermined" });
    render(<PushPromptHost agentStarted needsYouNow={false} />);
    await act(async () => undefined);
    expect(screen.getByTestId("push-preprompt")).toBeTruthy();
    const notifications = jest.requireMock("expo-notifications");
    expect(notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(screen.getByTestId("push-preprompt-allow")); });
    expect(notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/settings-detail/notifications");
  });

  it("Not now hides it and records when", async () => {
    permissions({ granted: false, status: "undetermined" });
    render(<PushPromptHost agentStarted needsYouNow />);
    await act(async () => undefined);
    await act(async () => { fireEvent.press(screen.getByTestId("push-preprompt-not-now")); });
    expect(screen.queryByTestId("push-preprompt")).toBeNull();
    expect(mockStore.get("matrix.mobile.push-preprompt.dismissed-at")).toMatch(/^\d+$/);
  });

  it("never shows when the phone already decided", async () => {
    permissions({ granted: false, status: "denied", canAskAgain: false });
    render(<PushPromptHost agentStarted needsYouNow />);
    await act(async () => undefined);
    expect(screen.queryByTestId("push-preprompt")).toBeNull();
  });
});
