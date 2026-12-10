import { act, cleanup, fireEvent, screen, within } from "@testing-library/react-native";

const mockPush = jest.fn();
const mockConfirmSignOut = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }) }));
jest.mock("@/lib/confirm-sign-out", () => ({ confirmSignOut: (input: unknown) => mockConfirmSignOut(input) }));
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isSignedIn: true, userId: "user_1", getToken: jest.fn(async () => "t"), signOut: jest.fn() }),
  useSession: () => ({ session: { id: "sess_phone" } }),
  useUser: () => ({
    user: {
      id: "user_1",
      fullName: "Hamed Example",
      primaryEmailAddress: { emailAddress: "hamed@example.com" },
      externalAccounts: [{ provider: "oauth_apple" }, { provider: "oauth_google" }],
      passwordEnabled: false,
      getSessions: async () => [
        { id: "sess_phone", latestActivity: { deviceType: "iPhone", browserName: "Matrix", isMobile: true } },
        { id: "sess_mac", latestActivity: { deviceType: "Macintosh", browserName: "Chrome", isMobile: false } },
      ],
    },
  }),
}));

import { Platform } from "react-native";
import { renderSettings, settingsRoute } from "../fixtures/studio-settings";

const AccountScreen = settingsRoute("account");

describe("Native Account matches M12.10 (Figma 3233:11519)", () => {
  afterEach(() => {
    cleanup();
    mockPush.mockClear();
    mockConfirmSignOut.mockClear();
  });

  it("shows the email, sign-in methods and devices card", async () => {
    renderSettings(<AccountScreen />);
    await act(async () => undefined);
    expect(await screen.findByText(`${Platform.OS === "ios" ? "This iPhone" : "This phone"}, Chrome on Mac`)).toBeTruthy();
    const card = screen.getByTestId("account-card");
    expect(within(card).getByText("hamed@example.com")).toBeTruthy();
    expect(within(card).getByText("Apple, Google")).toBeTruthy();
    expect(within(card).getByText("2")).toBeTruthy();
  });

  it("Export everything opens the export and deletion page", async () => {
    renderSettings(<AccountScreen />);
    await act(async () => undefined);
    expect(screen.getByText("Backed-up files and account records")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: /Export everything/ }));
    expect(mockPush).toHaveBeenCalledWith("/(studio)/(tabs)/more/settings/delete-account");
  });

  it("signs out of this phone with a neutral button, and Delete account is a separate destructive button", async () => {
    renderSettings(<AccountScreen />);
    await act(async () => undefined);
    const label = Platform.OS === "ios" ? "Sign out of this iPhone" : "Sign out of this phone";
    fireEvent.press(screen.getByRole("button", { name: label }));
    expect(mockConfirmSignOut).toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Delete account" }));
    expect(mockPush).toHaveBeenCalledWith("/(studio)/(tabs)/more/settings/delete-account");
  });
});
