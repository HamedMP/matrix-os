// Native Mobile (iOS) paywall, spec 2796: the purchase never ends in the
// wrong computer. A plan is built only once billing status shows it live for
// this account, and nothing starts a free computer while a plan purchase runs
// or Apple has charged one the server has not confirmed. The real gate
// (`app/index.tsx`), StoreKit faked at expo-iap and the platform at `fetch`.
import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert, Linking, Platform } from "react-native";

import { createPaywallWorld, type PaywallWorld } from "./app-store-paywall-world";
import { OWNER_TOKEN } from "./app-store-test-world";

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockSignOut = jest.fn(async () => undefined);
const mockRouter = { replace: (...args: unknown[]) => mockReplace(...args), push: (...args: unknown[]) => mockPush(...args) };
// Like Expo Router's, the navigation container is the same object on every render.
const mockNavigation = {};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useNavigationContainerRef: () => mockNavigation, useLocalSearchParams: () => ({}) }));
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isSignedIn: true, userId: "user_a", getToken: async () => "clerk-token", signOut: mockSignOut }),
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

/** Waits StoreKit's flow and the paywall's checks ask for: recorded, over at once unless held. */
const mockWaits: number[] = [];
const mockHeld = new Map<number, Array<() => void>>();
/** Every held wait, so each test ends with none left. */
const mockHeldWakes: Array<() => void> = [];
jest.mock("@/lib/app-store/storekit", () => ({
  ...jest.requireActual("@/lib/app-store/storekit"),
  defaultSleep: (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
    mockWaits.push(ms);
    if (signal?.aborted) return resolve();
    signal?.addEventListener("abort", () => resolve(), { once: true });
    const held = mockHeld.get(ms);
    if (held) {
      held.push(resolve);
      mockHeldWakes.push(resolve);
    }
    else setImmediate(resolve);
  }),
}));
let mockTimeZone = "America/Los_Angeles";
jest.mock("@/lib/app-store/plans", () => ({
  ...jest.requireActual("@/lib/app-store/plans"),
  deviceTimeZone: () => mockTimeZone,
}));

import Index from "../app/index";
import { PLAN_CHECK_INTERVAL_MS, PLAN_CHECK_LIMIT } from "../components/purchase/use-paywall";
import { UNFINISHED_CHECK_TIMEOUT_MS } from "../components/purchase/use-unfinished-plan-charge";

const STARTER = "com.matrixos.mobile.plan.starter.monthly";
const BUILDER = "com.matrixos.mobile.plan.builder.monthly";
const SUBSCRIBE = "Subscribe for $19.99/month";

let world: PaywallWorld;

beforeEach(() => {
  jest.clearAllMocks();
  mockWaits.length = 0;
  mockHeld.clear();
  mockTimeZone = "America/Los_Angeles";
  world = createPaywallWorld();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
});
afterEach(async () => {
  // A purchase left waiting would answer the next test's purchase (one at a time).
  mockHeld.clear();
  world.account.statusHeld = null;
  for (const wake of mockHeldWakes.splice(0)) wake();
  await settle(40);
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
  await press("See paid plans");
  expect(screen.getByRole("header", { name: "Choose your computer" })).toBeTruthy();
}

/** Presses the one control with this label on the screen; the ··· menu's items are not on it. */
async function press(label: string) {
  const matches = screen.getAllByLabelText(label).filter((element) => element.props.accessibilityRole !== "menuitem");
  expect(matches).toHaveLength(1);
  fireEvent.press(matches[0]!);
  await settle();
}

/** The one control with this label on the screen, leaving out the ··· menu's items. */
function control(label: string) {
  const matches = screen.getAllByLabelText(label).filter((element) => element.props.accessibilityRole !== "menuitem");
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

function header(name: string) {
  return screen.getByRole("header", { name });
}

describe("a plan is built only once billing status shows it live for this account", () => {
  it("starts nothing when Apple schedules a downgrade of another account's subscription, and says whose it is", async () => {
    // This Apple ID pays Builder for another Matrix account; StoreKit answers
    // a cheaper plan with that subscription's transaction.
    const held = world.storeKit.boughtOutsideApp(BUILDER);
    world.platform.answers.set(held.transactionId, [{ refuse: "linked_to_another_account" }]);
    world.storeKit.respond = () => held;
    await openPlans();
    await press(SUBSCRIBE);

    expect(world.account.starts).toEqual([]);
    expect(header("This App Store subscription belongs to another Matrix account")).toBeTruthy();
  });

  it("starts nothing when Restore counts purchases but this account has no live plan (6.6a)", async () => {
    world.storeKit.boughtOutsideApp("com.matrixos.mobile.credit.usd5");
    world.platform.restoreAnswer = { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0 };
    await openPlans();
    await press("Restore purchases");

    expect(world.account.starts).toEqual([]);
    expect(Alert.alert).toHaveBeenCalledWith("No plan to restore", "This Apple Account has no active Matrix plan for this account.");
    expect(header("Choose your computer")).toBeTruthy();
  });

  it("builds the plan this account already has when the server says it is billed by the App Store", async () => {
    world.platform.intentRefusal = "billed_by_app_store";
    await openPlans();
    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_hil" };
    await press(SUBSCRIBE);

    expect(world.storeKit.requests).toEqual([]);
    expect(world.account.starts).toEqual(["paid"]);
  });

  it("builds nothing when the server says billed by the App Store but status shows no live plan", async () => {
    world.platform.intentRefusal = "billed_by_app_store";
    await openPlans();
    await press(SUBSCRIBE);

    expect(world.account.starts).toEqual([]);
    expect(header("Purchase didn’t go through")).toBeTruthy();
  });

  it("starts the build once when 6.3's Check again and its own check both see the plan", async () => {
    world.storeKit.next = "ask_to_buy";
    let pollAnswered = () => {};
    mockHeld.set(PLAN_CHECK_INTERVAL_MS, []);
    await openPlans();
    await press(SUBSCRIBE);
    expect(header("Purchase pending")).toBeTruthy();

    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_hil" };
    // Both checks are on their way before either answers.
    let release = () => {};
    world.account.statusHeld = new Promise<void>((resolve) => { release = resolve; });
    pollAnswered = () => { for (const wake of mockHeld.get(PLAN_CHECK_INTERVAL_MS)!) wake(); };
    await act(async () => { pollAnswered(); });
    fireEvent.press(screen.getByLabelText("Check again"));
    await settle();
    world.account.statusHeld = null;
    await act(async () => { release(); });
    await settle(30);

    expect(world.account.starts).toEqual(["paid"]);
  });
});

describe("nothing starts a free computer while a plan purchase runs or waits on the server", () => {
  it("turns off Back, the plans and Change region while a purchase runs, so 3.1's free set-up stays out of reach", async () => {
    world.platform.defaultAnswer = () => ({ http: 502, body: "<html>Bad gateway</html>" });
    mockHeld.set(1_000, []);
    await openPlans();
    await press(SUBSCRIBE);

    expect(screen.getByLabelText(SUBSCRIBE).props.accessibilityState).toEqual(expect.objectContaining({ busy: true }));
    for (const label of ["Back", "Change region"]) {
      expect(screen.getByLabelText(label).props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    }
    for (const option of screen.getAllByRole("radio")) {
      expect(option.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    }
    await press("Back");
    expect(header("Choose your computer")).toBeTruthy();
    expect(world.account.starts).toEqual([]);
  });

  it("opens on 6.4, not the free set-up, when the app relaunches with a plan Apple charged and the server has not confirmed", async () => {
    world.storeKit.charge(STARTER, OWNER_TOKEN);
    world.platform.defaultAnswer = () => ({ http: 502, body: "<html>Bad gateway</html>" });
    mockHeld.set(PLAN_CHECK_INTERVAL_MS, []);
    await openGate();

    expect(header("Confirming your purchase")).toBeTruthy();
    expect(screen.queryByLabelText("Set up")).toBeNull();
    expect(world.account.starts).toEqual([]);
  });

  it("sends a charge the server refused for this account to support, never to the free set-up", async () => {
    world.storeKit.charge(STARTER, OWNER_TOKEN);
    world.platform.defaultAnswer = () => ({ refuse: "free_upgrade_unavailable" });
    await openGate();

    expect(header("We couldn’t finish your purchase")).toBeTruthy();
    expect(world.account.starts).toEqual([]);
  });

  it("still offers the free set-up when the unfinished charge is another account's subscription", async () => {
    world.storeKit.charge(STARTER, null);
    world.platform.defaultAnswer = () => ({ refuse: "linked_to_another_account" });
    await openGate();

    expect(header("Set up your free computer")).toBeTruthy();
  });

  describe("an unfinished charge the server confirms at launch", () => {
    it("goes on to the region step when the plan reached the server without one", async () => {
      world.storeKit.charge(STARTER, OWNER_TOKEN);
      await openGate();

      expect(header("Choose where your computer runs")).toBeTruthy();
      expect(world.account.starts).toEqual([]);
    });

    it("builds the plan when billing status shows it live in its region", async () => {
      const charge = world.storeKit.charge(STARTER, OWNER_TOKEN);
      world.platform.answer(charge.transactionId, "already_processed");
      world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_hil" };
      await openGate();

      expect(world.account.starts).toEqual(["paid"]);
    });

    it("goes back to the set-up screen, with its menu, when the build start is refused", async () => {
      const charge = world.storeKit.charge(STARTER, OWNER_TOKEN);
      world.platform.answer(charge.transactionId, "already_processed");
      world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_hil" };
      world.account.startRefusal = { status: 503, error: "provisioning_unavailable" };
      await openGate();

      expect(screen.queryByTestId("journey-loading")).toBeNull();
      expect(header("Set up your computer")).toBeTruthy();
      expect(screen.getByText("Matrix can’t start new computers right now. Try again in a few minutes.")).toBeTruthy();
      expect(screen.queryAllByTestId("ios-menu").length).toBeGreaterThan(0);
      expect(world.account.starts).toEqual([]);
    });

    it("starts nothing for an old transaction whose plan is no longer live", async () => {
      // A refunded or expired plan's transaction: the server answers already_processed.
      const stale = world.storeKit.charge(STARTER, OWNER_TOKEN);
      world.platform.answer(stale.transactionId, "already_processed");
      await openGate();

      expect(header("Set up your free computer")).toBeTruthy();
      expect(world.account.starts).toEqual([]);
    });

    it("shows 6.4 when an old confirmed transaction sits beside a charge the server has not confirmed", async () => {
      const stale = world.storeKit.charge(STARTER, OWNER_TOKEN);
      world.platform.answer(stale.transactionId, "already_processed");
      const fresh = world.storeKit.charge(BUILDER, OWNER_TOKEN);
      world.platform.answer(fresh.transactionId, { http: 502, body: "<html>Bad gateway</html>" });
      mockHeld.set(PLAN_CHECK_INTERVAL_MS, []);
      await openGate();

      expect(header("Confirming your purchase")).toBeTruthy();
      expect(world.account.starts).toEqual([]);
    });
  });

  it("sends a charge the server holds for support to support at launch, not to 6.4", async () => {
    world.storeKit.charge(STARTER, OWNER_TOKEN);
    world.platform.defaultAnswer = () => "pending";
    await openGate();

    expect(header("We couldn’t finish your purchase")).toBeTruthy();
    expect(control("Contact support")).toBeTruthy();
    expect(screen.queryAllByTestId("ios-menu").length).toBeGreaterThan(0);
    expect(world.account.starts).toEqual([]);
  });

  it("goes on to the journey when StoreKit does not answer the launch check in time", async () => {
    world.storeKit.module.getPendingTransactionsIOS = () => new Promise(() => undefined);
    await openGate();

    expect(mockWaits).toContain(UNFINISHED_CHECK_TIMEOUT_MS);
    expect(header("Set up your free computer")).toBeTruthy();
  });
});

describe("6.3 and 6.4 stop asking after a while", () => {
  it("offers support from 6.4 after a minute, stops asking, and keeps the transaction for the next launch", async () => {
    world.platform.defaultAnswer = () => ({ http: 502, body: "<html>Bad gateway</html>" });
    await openPlans();
    await press(SUBSCRIBE);
    await settle(PLAN_CHECK_LIMIT * 6);

    expect(header("Still confirming your purchase")).toBeTruthy();
    expect(screen.queryByLabelText("Set up")).toBeNull();
    expect(screen.queryByLabelText("Back to plans")).toBeNull();
    expect(world.storeKit.finished).toEqual([]);
    const checks = world.account.statusChecks;
    await settle(30);
    expect(world.account.statusChecks).toBe(checks);

    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await press("Contact support");
    expect(openURL).toHaveBeenCalledWith("mailto:support@matrix-os.com");
    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_hil" };
    await press("Check again");
    expect(world.account.starts).toEqual(["paid"]);
  });

  it("offers support from 6.3 after a minute, with neutral words, and still goes back to the plans", async () => {
    world.storeKit.next = "ask_to_buy";
    await openPlans();
    await press(SUBSCRIBE);
    expect(screen.getByText(/family organizer or your bank/)).toBeTruthy();
    expect(screen.queryByText(/family group needs to approve/)).toBeNull();
    await settle(PLAN_CHECK_LIMIT * 6);

    expect(control("Contact support")).toBeTruthy();
    const checks = world.account.statusChecks;
    await settle(30);
    expect(world.account.statusChecks).toBe(checks);
    await press("Back to plans");
    expect(header("Choose your computer")).toBeTruthy();
  });

  it("stops asking once 6.4 is gone", async () => {
    world.platform.defaultAnswer = () => ({ http: 502, body: "<html>Bad gateway</html>" });
    await openPlans();
    await press(SUBSCRIBE);
    screen.unmount();
    const checks = world.account.statusChecks;
    await settle(30);
    expect(world.account.statusChecks).toBe(checks);
  });
});

describe("Apple's billing retry after the grace period", () => {
  it("shows the plan's payment problem with Manage subscription, never the free set-up as the plan", async () => {
    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_ash" };
    world.account.planStatus = "past_due";
    await openGate();

    expect(header("Your App Store payment didn’t go through")).toBeTruthy();
    expect(screen.getByLabelText("Manage subscription")).toBeTruthy();
    expect(screen.queryByText("Your plan is active")).toBeNull();
    expect(screen.queryByLabelText("Set up")).toBeNull();
    expect(world.account.starts).toEqual([]);
  });

  it("shows the same to an owner who cannot take the free plan, instead of 'No active plan'", async () => {
    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_ash" };
    world.account.planStatus = "past_due";
    world.account.free = "none";
    await openGate();

    expect(header("Your App Store payment didn’t go through")).toBeTruthy();
  });

  it("sets up the paid computer while Apple's grace period lasts", async () => {
    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_ash" };
    world.account.planStatus = "past_due";
    world.account.graceEndsAt = "2026-12-20T10:00:00.000Z";
    await openGate();

    expect(header("Set up your computer")).toBeTruthy();
  });
});

describe("the region step", () => {
  beforeEach(() => {
    world.account.plan = { planSlug: "matrix_starter", regionSlug: null };
  });

  it("saves the region once when Continue is tapped twice", async () => {
    let answer = () => {};
    world.account.regionHeld = new Promise<void>((resolve) => { answer = resolve; });
    await openGate();
    const cont = screen.getByLabelText("Continue");
    fireEvent.press(cont);
    fireEvent.press(cont);
    await settle();
    expect(screen.getByLabelText("Continue").props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    await act(async () => { answer(); });
    await settle();

    expect(world.account.regionChoices).toHaveLength(1);
    expect(world.account.starts).toEqual(["paid"]);
  });

  it("says the region was not saved when the network fails, and keeps the step", async () => {
    world.account.regionDown = true;
    await openGate();
    await press("Continue");

    expect(screen.getByText("We couldn’t save your region. Check your connection, then try again.")).toBeTruthy();
    expect(world.account.starts).toEqual([]);
  });

  it("offers Check again and support when the plan is sold in no region", async () => {
    world.account.soldRegions = [];
    await openGate();

    expect(header("No region available")).toBeTruthy();
    expect(control("Contact support")).toBeTruthy();
    world.account.soldRegions = null;
    await press("Check again");
    expect(header("Choose where your computer runs")).toBeTruthy();
  });
});

describe("other answers on 6.1", () => {
  it("says purchases are off (6.7b) when the server stops selling between load and tap", async () => {
    await openPlans();
    world.platform.canPurchaseInApp = false;
    world.platform.intentRefusal = "unavailable";
    await press(SUBSCRIBE);

    expect(header("Purchases are turned off")).toBeTruthy();
    expect(world.storeKit.requests).toEqual([]);
  });

  it("says nothing was charged (6.5) when the server did not answer and still sells", async () => {
    await openPlans();
    world.platform.intentRefusal = "unavailable";
    await press(SUBSCRIBE);

    expect(header("Purchase didn’t go through")).toBeTruthy();
  });

  it("asks to wait a few minutes after too many tries", async () => {
    world.platform.intentRefusal = "rate_limited";
    await openPlans();
    await press(SUBSCRIBE);

    expect(screen.getByText("You’ve tried a few times. Wait a few minutes, then try again.")).toBeTruthy();
  });

  it("asks to restore a purchase Apple has but no account holds yet", async () => {
    world.platform.defaultAnswer = () => "unclaimed";
    await openPlans();
    await press(SUBSCRIBE);

    expect(header("Restore your purchase")).toBeTruthy();
    expect(screen.getByLabelText("Restore purchases")).toBeTruthy();
  });

  it("says the account is billed on the web, without a link or a price, for an open web checkout", async () => {
    world.platform.intentRefusal = "billed_elsewhere";
    await openPlans();
    await press(SUBSCRIBE);

    expect(header("This account is billed on the web")).toBeTruthy();
    expect(screen.queryByText(/plan is billed|\$|matrix-os\.com/)).toBeNull();
  });

  it("offers no paid plan on Android even when the server sells in the app", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    world.platform.canPurchaseInApp = true;
    await openGate();

    expect(header("Set up your free computer")).toBeTruthy();
    expect(screen.queryByLabelText("See paid plans")).toBeNull();
  });
});
