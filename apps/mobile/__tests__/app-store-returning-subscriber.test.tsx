// Native Mobile (iOS), spec 2796 J2 and J9: an owner whose App Store plan
// ended and whose computer is paused. The gate says the plan ended, and 6.1
// sells only what that computer can deliver, where it is. The real gate
// (`app/index.tsx`), StoreKit faked at expo-iap and the platform at `fetch`.
import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Linking, Platform } from "react-native";

import { PLANS_IN_EUROPE_AND_US, createPaywallWorld, type PaywallWorld } from "./app-store-paywall-world";

const mockRouter = { replace: jest.fn(), push: jest.fn() };
// Like Expo Router's, the navigation container is the same object on every render.
const mockNavigation = {};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useNavigationContainerRef: () => mockNavigation, useLocalSearchParams: () => ({}) }));
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isSignedIn: true, userId: "user_a", getToken: async () => "clerk-token", signOut: async () => undefined }),
  getClerkInstance: () => ({ user: { id: "user_a" } }),
}));
jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://app.matrix-os.com",
  getSelectedGatewayConnection: async () => ({ url: "https://app.matrix-os.com" }),
  isHostedGatewayUrl: () => true,
  getMobileJourneyGatewayUrl: (url: string) => url,
  // The primary computer, whose requests name no slot.
  getMobileJourneyRuntimeSlot: () => undefined,
}));
jest.mock("@/lib/notifications/sign-out", () => ({
  signOutWithNotifications: ({ signOut }: { signOut: () => Promise<void> }) => signOut(),
}));
jest.mock("@/components/auth/SignInScreen", () => ({ SignInScreen: () => null }));
jest.mock("@expo/ui/swift-ui", () => require("./account-menu-test-utils").swiftUiMenuMock());
jest.mock("@expo/ui/swift-ui/modifiers", () => ({
  ...require("./account-menu-test-utils").swiftUiModifiersMock(),
  presentationBackground: () => ({ $type: "presentationBackground" }),
}));
jest.mock("@expo/ui", () => {
  const { View } = jest.requireActual("react-native") as typeof import("react-native");
  return {
    BottomSheet: ({ isPresented, children, testID }: { isPresented: boolean; children: ReactNode; testID?: string }) =>
      isPresented ? <View testID={testID}>{children}</View> : null,
    RNHostView: ({ children }: { children: ReactNode }) => children,
  };
});
// The waits StoreKit's flow and the paywall's checks ask for are over at once.
jest.mock("@/lib/app-store/storekit", () => ({
  ...jest.requireActual("@/lib/app-store/storekit"),
  defaultSleep: () => new Promise<void>((resolve) => { setImmediate(resolve); }),
}));
// The phone is in Europe and the computer in Oregon, as in the reported case.
jest.mock("@/lib/app-store/plans", () => ({
  ...jest.requireActual("@/lib/app-store/plans"),
  deviceTimeZone: () => "Europe/Amsterdam",
}));

import Index from "../app/index";

const STARTER_IN_OREGON = "Starter, $19.99/month, 3 vCPU · 4 GB RAM · 80 GB disk";
const BUILDER_IN_OREGON = "Builder, $49.99/month, 4 vCPU · 8 GB RAM · 160 GB disk";

let world: PaywallWorld;

beforeEach(() => {
  jest.clearAllMocks();
  world = createPaywallWorld();
  // A Builder computer in Hillsboro; the plan ended with its renewal off.
  world.account.planRegions = PLANS_IN_EUROPE_AND_US;
  world.account.plan = { planSlug: "matrix_builder", regionSlug: "region_hil" };
  world.account.planStatus = "canceled";
  world.account.autoRenew = false;
  world.account.computer = true;
  world.account.free = "none";
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  await settle();
  world.dispose();
  jest.restoreAllMocks();
});

async function settle(rounds = 12) {
  for (let round = 0; round < rounds; round += 1) {
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  }
}

async function openGate() {
  render(<Index />);
  await settle();
}

async function openPlans() {
  await openGate();
  await press("Choose a plan");
}

/** Presses the one control with this label on the screen; the ··· menu's items are not on it. */
async function press(label: string) {
  const matches = screen.getAllByLabelText(label).filter((element) => element.props.accessibilityRole !== "menuitem");
  expect(matches).toHaveLength(1);
  fireEvent.press(matches[0]!);
  await settle();
}

function plansForSale() {
  return screen.getAllByRole("radio").map((option) => option.props.accessibilityLabel as string);
}

describe("6.1 for an owner whose paused computer still exists", () => {
  it("shows that computer, where it is, and sells only the plans it can deliver", async () => {
    await openPlans();

    expect(screen.getByRole("header", { name: "Choose your computer" })).toBeTruthy();
    expect(screen.getByText("Your computer runs in Hillsboro, Oregon")).toBeTruthy();
    // On Builder's card, and as the size of the computer itself.
    expect(screen.getAllByText("4 vCPU · 8 GB RAM · 160 GB disk")).toHaveLength(2);
    expect(plansForSale()).toEqual([STARTER_IN_OREGON, BUILDER_IN_OREGON]);
    expect(screen.queryByText(/Nuremberg|Closest/)).toBeNull();
    expect(screen.queryByLabelText("Change region")).toBeNull();
  });

  it("buys the plan for the region the computer runs in, not the phone's", async () => {
    await openPlans();
    fireEvent.press(screen.getByLabelText(BUILDER_IN_OREGON));
    await press("Subscribe for $49.99/month");

    expect(world.platform.intents).toEqual([
      { kind: "plan", planSlug: "matrix_builder", regionSlug: "region_hil", intentId: world.platform.intentId(1) },
    ]);
  });

  it("does not ask for another region when the plan stopped being sold there", async () => {
    await openPlans();
    world.platform.intentRefusal = "capacity_unavailable";
    await press("Subscribe for $19.99/month");

    expect(screen.getByRole("header", { name: "Purchase didn’t go through" })).toBeTruthy();
    expect(screen.getByText("This plan isn’t available where your computer runs right now. Try again later.")).toBeTruthy();
    expect(screen.queryByText(/another region/)).toBeNull();
  });

  it("does not sell the ended plan again when its computer is bigger than the paused one", async () => {
    // Upgraded to Max in iOS Settings: the computer stayed a Builder one.
    world.account.plan = { planSlug: "matrix_max", regionSlug: "region_hil" };
    world.account.computerSize = { vcpus: 4, memoryGb: 8, diskGb: 160 };
    await openPlans();

    expect(plansForSale()).toEqual([STARTER_IN_OREGON, BUILDER_IN_OREGON]);
  });

  it.each([
    ["every plan sold there is bigger", () => { world.account.computerSize = { vcpus: 1, memoryGb: 2, diskGb: 40 }; }],
    ["its size is unknown", () => { world.account.computerSize = "unknown"; }],
    ["nothing is sold where it runs", () => { world.account.plan = { planSlug: "matrix_builder", regionSlug: "region_ash" }; world.account.computerSize = { vcpus: 4, memoryGb: 8, diskGb: 160 }; }],
  ])("sells nothing and offers support when %s", async (_why, arrange) => {
    arrange();
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await openPlans();

    expect(screen.getByRole("header", { name: "We can’t match a plan to your computer" })).toBeTruthy();
    expect(screen.queryByText(/Subscribe for/)).toBeNull();
    await press("Contact support");
    expect(openURL).toHaveBeenCalledWith("mailto:support@matrix-os.com");

    await press("Back");
    expect(screen.getByLabelText("Choose a plan")).toBeTruthy();
  });

  it("is the usual 6.1 once the paused computer was deleted", async () => {
    world.account.computer = false;
    await openPlans();

    expect(screen.getByText("Runs in Nuremberg, Germany · Closest")).toBeTruthy();
    expect(screen.getByLabelText("Change region")).toBeTruthy();
    expect(screen.queryByText(/Your computer runs in/)).toBeNull();
    expect(plansForSale()).toEqual([
      "Starter, $19.99/month, 2 vCPU · 4 GB RAM · 80 GB disk",
      "Builder, $49.99/month, 8 vCPU · 16 GB RAM · 320 GB disk",
      "Max, $99.99/month, 12 vCPU · 24 GB RAM · 480 GB disk",
    ]);
  });
});

describe("the gate once an App Store plan ended", () => {
  it("says the plan ended and the computer is paused", async () => {
    await openGate();

    expect(screen.getByRole("header", { name: "Your Builder plan has ended" })).toBeTruthy();
    expect(screen.getByText("The subscription ended. Your computer is paused until you subscribe again.")).toBeTruthy();
    expect(screen.queryByText("No active plan")).toBeNull();
  });

  it("says so when the plan ended because Apple couldn't take the payment", async () => {
    world.account.autoRenew = true;
    await openGate();

    expect(screen.getByText("Apple couldn’t take the payment, so the subscription stopped. Your computer is paused until you subscribe again.")).toBeTruthy();
  });

  it("says nothing of a paused computer when there is none", async () => {
    world.account.computer = false;
    await openGate();

    expect(screen.getByRole("header", { name: "Your Builder plan has ended" })).toBeTruthy();
    expect(screen.getByText("The subscription ended.")).toBeTruthy();
    expect(screen.queryByText(/paused/)).toBeNull();
  });

  it("does not ask to subscribe where this build cannot sell a plan", async () => {
    world.platform.canPurchaseInApp = false;
    await openGate();

    expect(screen.getByText("The subscription ended. Your computer is paused.")).toBeTruthy();
    expect(screen.queryByLabelText("Choose a plan")).toBeNull();
    expect(screen.queryByText(/subscribe|website|browser|matrix-os\.com/i)).toBeNull();
  });

  it.each([
    ["a plan billed on the web that ended", () => { world.account.plan = null; world.account.webPlan = "matrix_builder"; world.account.webPlanStatus = "canceled"; }],
    ["an owner who never had a plan", () => { world.account.plan = null; }],
    ["a billing status that cannot be read", () => { world.account.statusDown = true; }],
    ["Android", () => { jest.replaceProperty(Platform, "OS", "android"); }],
  ])("keeps 'No active plan' for %s", async (_who, arrange) => {
    arrange();
    await openGate();

    expect(screen.getByRole("header", { name: "No active plan" })).toBeTruthy();
    expect(screen.queryByText(/has ended|paused/)).toBeNull();
  });
});
