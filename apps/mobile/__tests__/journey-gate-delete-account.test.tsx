const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockFetchMobileJourney = jest.fn();

// Like Expo Router's, the router and navigation container are the same objects on every render.
const mockRouter = { replace: mockReplace, push: mockPush };
const mockNavigation = {};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useNavigationContainerRef: () => mockNavigation, useLocalSearchParams: () => ({}) }));
// Clerk's own hook returns the same functions on every render.
const mockGetToken = async () => "session-token";
const mockSignOut = jest.fn();
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({
    isSignedIn: true,
    userId: "user_a",
    getToken: mockGetToken,
    signOut: mockSignOut,
  }),
}));
jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://example.test",
  getSelectedGatewayConnection: async () => ({ url: "https://example.test" }),
  isHostedGatewayUrl: () => true,
  getMobileJourneyGatewayUrl: (url: string) => url,
  getMobileJourneyRuntimeSlot: () => undefined,
}));
const mockRequestProvisionStart = jest.fn();
jest.mock("@/lib/journey", () => ({
  ...jest.requireActual("@/lib/journey"),
  fetchMobileJourney: (...args: unknown[]) => mockFetchMobileJourney(...args),
  requestMobileProvisionStart: (...args: unknown[]) => mockRequestProvisionStart(...args),
}));
jest.mock("@/components/auth/SignInScreen", () => ({ SignInScreen: () => null }));
jest.mock("@expo/ui/swift-ui", () => require("./account-menu-test-utils").swiftUiMenuMock());
jest.mock("@expo/ui/swift-ui/modifiers", () => require("./account-menu-test-utils").swiftUiModifiersMock());

import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import Index from "../app/index";

const journey = (phase: string) => ({
  status: "ok",
  journey: { phase, detail: "detail", nextAction: { kind: "wait" } },
});

// An account can exist without ever getting past this gate (no plan, a build
// that failed), so deletion has to be reachable from the gate's ··· menu.
describe("account deletion from the journey gate", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each(["plan_required", "provisioning_failed"])(
    "opens the delete account screen from the %s gate",
    async (phase) => {
      mockFetchMobileJourney.mockResolvedValue(journey(phase));
      render(<Index />);

      fireEvent.press(await screen.findByLabelText("Delete account"));

      expect(mockPush).toHaveBeenCalledWith("/settings-detail/delete-account");
      expect(mockReplace).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["the session no longer resolves to an account", journey("account_required"), "journey-sign-in"],
    ["the session expired", { status: "unauthorized" }, "journey-sign-in"],
    ["Matrix cannot be reached", { status: "unreachable" }, "journey-check-connection"],
  ])("does not offer deletion when %s", async (_name, result, settledTestId) => {
    mockFetchMobileJourney.mockResolvedValue(result);
    render(<Index />);

    await screen.findByTestId(settledTestId);

    expect(screen.queryByLabelText("Delete account")).toBeNull();
  });

  it("does not offer deletion while the journey is still loading", () => {
    mockFetchMobileJourney.mockReturnValue(new Promise(() => {}));
    render(<Index />);

    expect(screen.getByTestId("journey-loading")).toBeTruthy();
    expect(screen.queryByLabelText("Delete account")).toBeNull();
  });
});

// Try again on "Can’t reach Matrix" only re-checks; starting a build from a
// connection error would surprise someone who never pressed Set up.
describe("Can’t reach Matrix", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("asks the platform again on Try again, without starting setup", async () => {
    mockFetchMobileJourney.mockResolvedValueOnce({ status: "unreachable" });
    mockFetchMobileJourney.mockResolvedValueOnce({
      status: "ok",
      journey: { phase: "install_choices_required", detail: "detail", nextAction: { kind: "start_provision" } },
    });
    render(<Index />);

    fireEvent.press(await screen.findByLabelText("Try again"));

    expect(await screen.findByText("Set up your free computer")).toBeTruthy();
    expect(mockFetchMobileJourney).toHaveBeenCalledTimes(2);
    expect(mockRequestProvisionStart).not.toHaveBeenCalled();
  });
});
