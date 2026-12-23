// Native Mobile (iOS) paywall, spec 2796 double-billing guards and binding:
// while a plan purchase from this device may still go through, 6.1 keeps the
// free plan off and says why; Restore names the signed-in account before it
// links a purchase that has none, from 6.1 and from "Restore your purchase";
// and a charge Restore could not apply offers support. The real gate
// (`app/index.tsx`), StoreKit faked at expo-iap and the platform at `fetch`.
import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert, type AlertButton } from "react-native";

import { createPaywallWorld, type PaywallWorld } from "./app-store-paywall-world";

const mockRouter = { replace: jest.fn(), push: jest.fn() };
const mockNavigation = {};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useNavigationContainerRef: () => mockNavigation, useLocalSearchParams: () => ({}) }));
/** The user the session token names: Clerk can sign another account in while Restore asks. */
let mockTokenUser = "user_a";
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isSignedIn: true, userId: "user_a", getToken: async () => (require("./app-store-test-world") as typeof import("./app-store-test-world")).sessionToken(mockTokenUser), signOut: async () => undefined }),
  getClerkInstance: () => ({ user: { id: "user_a", primaryEmailAddress: { emailAddress: "owner@example.com" } } }),
}));
jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://app.matrix-os.com",
  getSelectedGatewayConnection: async () => ({ url: "https://app.matrix-os.com" }),
  isHostedGatewayUrl: () => true,
  getMobileJourneyGatewayUrl: (url: string) => url,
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
jest.mock("@/lib/app-store/storekit", () => ({
  ...jest.requireActual("@/lib/app-store/storekit"),
  defaultSleep: (_ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    setImmediate(resolve);
  }),
}));
jest.mock("@/lib/app-store/plans", () => ({
  ...jest.requireActual("@/lib/app-store/plans"),
  deviceTimeZone: () => "America/Los_Angeles",
}));

import Index from "../app/index";

const PLAN = "com.matrixos.mobile.plan.builder.monthly";
const SUBSCRIBE = "Subscribe for $19.99/month";
const counts = (some: Record<string, number>) => ({ restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0, ...some });

let world: PaywallWorld;

beforeEach(() => {
  jest.clearAllMocks();
  mockTokenUser = "user_a";
  world = createPaywallWorld();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
});
afterEach(async () => {
  await settle(40);
  world.dispose();
  jest.restoreAllMocks();
});

async function settle(rounds = 12) {
  for (let round = 0; round < rounds; round += 1) {
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  }
}

async function openPlans() {
  render(<Index />);
  await settle();
  await press("See paid plans");
  expect(screen.getByRole("header", { name: "Choose your computer" })).toBeTruthy();
}

async function press(label: string) {
  const matches = screen.getAllByLabelText(label).filter((element) => element.props.accessibilityRole !== "menuitem");
  expect(matches).toHaveLength(1);
  fireEvent.press(matches[0]!);
  await settle();
}

const freeCard = () => screen.getByTestId("paywall-plan-free");

/** The last native alert's title and message, and a way to tap one of its buttons. */
function lastAlert() {
  const [title, message, buttons] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
  return {
    title,
    message,
    async tap(text: string) {
      const button = (buttons as AlertButton[]).find((candidate) => candidate.text === text)!;
      await act(async () => { button.onPress?.(); });
      await settle();
    },
  };
}

describe("6.1's free plan while a plan purchase may still go through", () => {
  it("stays off after 6.3's Back to plans, and says why", async () => {
    world.storeKit.next = "ask_to_buy";
    await openPlans();
    expect(freeCard().props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    await press(SUBSCRIBE);
    expect(screen.getByRole("header", { name: "Purchase pending" })).toBeTruthy();

    await press("Back to plans");

    expect(freeCard().props.accessibilityState).toEqual(expect.objectContaining({ disabled: true, checked: false }));
    expect(screen.getByText("Not available while your plan purchase is pending")).toBeTruthy();
    fireEvent.press(freeCard());
    await settle();
    expect(screen.queryByLabelText("Set up")).toBeNull();
    expect(world.account.starts).toEqual([]);
  });

  it("still sells another paid plan on this iPhone, as a change of the purchase it holds", async () => {
    world.storeKit.next = "ask_to_buy";
    await openPlans();
    await press(SUBSCRIBE);
    await press("Back to plans");

    fireEvent.press(screen.getByLabelText(/^Max/));
    await settle();
    world.storeKit.next = "ask_to_buy";
    await press("Subscribe for $99.99/month");

    expect(world.platform.intents).toHaveLength(2);
    expect(world.platform.intents[1]).toMatchObject({ planSlug: "matrix_max", replacesIntentId: world.platform.intentId(1) });
    expect(screen.getByRole("header", { name: "Purchase pending" })).toBeTruthy();
  });

  it("stays off when another plan replaces the pending one and that is cancelled", async () => {
    world.storeKit.next = "ask_to_buy";
    await openPlans();
    await press(SUBSCRIBE);
    await press("Back to plans");

    fireEvent.press(screen.getByLabelText(/^Max/));
    await settle();
    world.storeKit.next = "cancel";
    await press("Subscribe for $99.99/month");

    expect(world.platform.releases).toEqual([world.platform.intentId(2)]);
    expect(freeCard().props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(screen.getByText("Not available while your plan purchase is pending")).toBeTruthy();
  });

  it("is back once a cancel gives the purchase's intent back", async () => {
    world.storeKit.next = "cancel";
    await openPlans();
    await press(SUBSCRIBE);

    expect(world.platform.releases).toEqual([world.platform.intentId(1)]);
    expect(freeCard().props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    expect(screen.queryByText("Not available while your plan purchase is pending")).toBeNull();
  });
});

describe("6.5 after a StoreKit error", () => {
  it("says the purchase couldn't be confirmed when the error can't tell whether Apple charged, and keeps Free off", async () => {
    world.storeKit.next = "fail";
    world.storeKit.failCode = "network-error";
    await openPlans();
    await press(SUBSCRIBE);

    expect(screen.getByRole("header", { name: "We couldn’t confirm your purchase" })).toBeTruthy();
    expect(screen.getByText("If Apple charged you, your plan will start on its own. If not, you can try again.")).toBeTruthy();
    expect(screen.queryByText(/haven’t been charged/)).toBeNull();
    expect(screen.getByLabelText("Try again")).toBeTruthy();
    await press("Back to plans");

    expect(world.platform.releases).toEqual([]);
    expect(freeCard().props.accessibilityState).toEqual(expect.objectContaining({ disabled: true, checked: false }));
    expect(screen.getByText("Not available while your plan purchase is pending")).toBeTruthy();
  });

  it("still says nothing was charged when StoreKit proves it, and turns Free back on", async () => {
    world.storeKit.next = "fail";
    world.storeKit.failCode = "item-unavailable";
    await openPlans();
    await press(SUBSCRIBE);

    expect(screen.getByRole("header", { name: "Purchase didn’t go through" })).toBeTruthy();
    expect(screen.getByText("You haven’t been charged. Try again, or go back and pick another plan.")).toBeTruthy();
    await press("Back to plans");

    expect(world.platform.releases).toEqual([world.platform.intentId(1)]);
    expect(freeCard().props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    expect(screen.queryByText("Not available while your plan purchase is pending")).toBeNull();
  });
});

describe("6.1 gives back a purchase StoreKit never charged", () => {
  it("turns Free back on after a start whose answer was lost, without a relaunch", async () => {
    world.platform.intentAnswer = "lost";
    await openPlans();
    await press(SUBSCRIBE);
    await press("Back to plans");

    expect(world.platform.releases).toEqual([world.platform.intentId(1)]);
    expect(freeCard().props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
  });

  it("tries the give-back again when 6.1 opens", async () => {
    world.platform.releaseAnswer = "network_down";
    world.storeKit.next = "cancel";
    await openPlans();
    await press(SUBSCRIBE);
    expect(freeCard().props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));

    world.platform.releaseAnswer = "released";
    fireEvent.press(screen.getByLabelText("Back"));
    await settle();
    await press("See paid plans");

    expect(world.platform.releases).toEqual([world.platform.intentId(1)]);
    expect(freeCard().props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
  });
});

describe("a purchase that starts while 6.1 gives one back", () => {
  it("keeps its hold when the give-back answers before the start does", async () => {
    world.platform.releaseAnswer = "network_down";
    world.storeKit.next = "cancel";
    await openPlans();
    await press(SUBSCRIBE);
    world.platform.releaseAnswer = "released";
    let leftover!: () => void;
    world.platform.releaseDelay = new Promise((resolve) => { leftover = resolve; });
    fireEvent.press(screen.getByLabelText("Back"));
    await settle();
    await press("See paid plans"); // 6.1 gives the cancelled intent back; the answer waits

    let start!: () => void;
    world.platform.intentDelay = new Promise((resolve) => { start = resolve; });
    let atSheet: string | undefined;
    world.storeKit.onSheet = () => { atSheet = world.platform.ledger.get(world.platform.intentId(2))?.status; };
    world.storeKit.next = "ask_to_buy";
    await press(SUBSCRIBE);
    leftover();
    await settle();
    start();
    await settle();

    expect(atSheet).toBe("open");
    expect(world.platform.releases).toEqual([world.platform.intentId(1)]);
  });
});

describe("Restore names the account before it links a purchase that has none", () => {
  it("asks on 6.1, naming the signed-in email, and Cancel changes nothing", async () => {
    await openPlans();
    world.storeKit.boughtOutsideApp(PLAN);
    world.platform.restoreAnswer = (claim) => counts(claim ? { restored: 1 } : { unclaimed: 1 });
    await press("Restore purchases");

    const question = lastAlert();
    expect(question.title).toBe("Restore to this account?");
    expect(question.message).toMatch(/owner@example\.com/);
    expect(question.message).toMatch(/can’t move them to another account in the app/);
    await question.tap("Cancel");

    expect(world.platform.restores).toHaveLength(1);
    expect(world.platform.restores[0]).not.toHaveProperty("claim");
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("header", { name: "Choose your computer" })).toBeTruthy();
  });

  it("links the purchase from \"Restore your purchase\" after a yes", async () => {
    world.platform.defaultAnswer = () => "unclaimed";
    await openPlans();
    await press(SUBSCRIBE);
    expect(screen.getByRole("header", { name: "Restore your purchase" })).toBeTruthy();
    world.platform.restoreAnswer = (claim) => counts(claim ? { restored: 1 } : { unclaimed: 1 });
    await press("Restore purchases");

    await lastAlert().tap("Restore");

    expect(world.platform.restores.map((sent) => sent.claim)).toEqual([undefined, true]);
  });

  it("says Restore didn't go through when another account signed in before the yes was sent, and links nothing", async () => {
    await openPlans();
    world.storeKit.boughtOutsideApp(PLAN);
    world.platform.restoreAnswer = (claim) => counts(claim ? { restored: 1 } : { unclaimed: 1 });
    await press("Restore purchases");

    mockTokenUser = "user_b";
    await lastAlert().tap("Restore");

    expect(world.platform.restores.map((sent) => sent.claim)).toEqual([undefined]);
    expect(Alert.alert).toHaveBeenLastCalledWith("Couldn’t restore purchases", "Check your connection, then try again.");
  });
});

describe("a charge Restore could not apply", () => {
  it("says Apple took the payment and offers support", async () => {
    await openPlans();
    world.storeKit.boughtOutsideApp(PLAN);
    world.platform.restoreAnswer = counts({ notApplied: 1 });
    await press("Restore purchases");

    expect(screen.getByRole("header", { name: "We couldn’t finish your purchase" })).toBeTruthy();
    expect(screen.getByText(/Apple took the payment/)).toBeTruthy();
    expect(screen.getAllByLabelText("Contact support").filter((element) => element.props.accessibilityRole !== "menuitem")).toHaveLength(1);
  });
});
