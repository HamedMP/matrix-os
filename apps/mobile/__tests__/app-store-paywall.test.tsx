// Native Mobile (iOS) paywall, spec 2796 J1–J7 and J13: the real gate
// (`app/index.tsx`) with StoreKit faked at expo-iap's native module and the
// platform faked at `fetch` (app-store-paywall-world.ts).
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { Alert, Linking, Platform } from "react-native";
import * as Clipboard from "expo-clipboard";

import { createPaywallWorld, type PaywallWorld } from "./app-store-paywall-world";

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockSignOut = jest.fn(async () => undefined);
const mockRouter = { replace: (...args: unknown[]) => mockReplace(...args), push: (...args: unknown[]) => mockPush(...args) };
// Like Expo Router's, the navigation container is the same object on every render.
const mockNavigation = {};
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useNavigationContainerRef: () => mockNavigation, useLocalSearchParams: () => mockParams }));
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

/** Waits StoreKit's flow and the gate's checks ask for: recorded, over at once unless held. */
const mockWaits: number[] = [];
const mockHeld = new Map<number, Array<() => void>>();
jest.mock("@/lib/app-store/storekit", () => ({
  ...jest.requireActual("@/lib/app-store/storekit"),
  defaultSleep: (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
    mockWaits.push(ms);
    if (signal?.aborted) return resolve();
    signal?.addEventListener("abort", () => resolve(), { once: true });
    const held = mockHeld.get(ms);
    if (held) held.push(resolve);
    else setImmediate(resolve);
  }),
}));
let mockTimeZone = "America/Los_Angeles";
jest.mock("@/lib/app-store/plans", () => ({
  ...jest.requireActual("@/lib/app-store/plans"),
  deviceTimeZone: () => mockTimeZone,
}));

import Index from "../app/index";
import { startAppStoreTransactionListener } from "../lib/app-store/listener";

let world: PaywallWorld;

beforeEach(() => {
  jest.clearAllMocks();
  mockWaits.length = 0;
  mockHeld.clear();
  mockTimeZone = "America/Los_Angeles";
  mockParams = {};
  world = createPaywallWorld();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
});
afterEach(() => {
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

async function openPlans(label = "See paid plans") {
  await openGate();
  fireEvent.press(screen.getByLabelText(label));
  await settle();
  expect(screen.getByRole("header", { name: "Choose your computer" })).toBeTruthy();
}

function planOptions() {
  return screen.getAllByRole("radio").map((option) => [option.props.accessibilityLabel, option.props.accessibilityState?.checked]);
}

/** Presses the one control with this label on the screen; the ··· menu's items are not on it. */
async function press(label: string) {
  const matches = screen.getAllByLabelText(label).filter((element) => element.props.accessibilityRole !== "menuitem");
  expect(matches).toHaveLength(1);
  fireEvent.press(matches[0]!);
  await settle();
}

describe("J1: paid plans from 3.1 Set up your free computer", () => {
  it("shows 6.1 with Free, the three plans at Apple's prices, Starter picked, in the closest region", async () => {
    await openPlans();

    expect(screen.getByText("Paid plans are always on and billed monthly.")).toBeTruthy();
    expect(planOptions()).toEqual([
      ["Free, $0", false],
      ["Starter, $19.99/month, 3 vCPU · 4 GB RAM · 80 GB disk", true],
      ["Builder, $49.99/month, 8 vCPU · 16 GB RAM · 320 GB disk", false],
      ["Max, $99.99/month, 12 vCPU · 24 GB RAM · 480 GB disk", false],
    ]);
    expect(screen.getByText("Runs in Hillsboro, Oregon · Closest")).toBeTruthy();
    expect(screen.getByLabelText("Subscribe for $19.99/month")).toBeTruthy();
    expect(screen.getByText(
      "Starter, 1 month at $19.99. Renews automatically each month until you cancel in Settings at least 24 hours before renewal.",
    )).toBeTruthy();
    expect(screen.getByRole("link", { name: "Terms of Use" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toBeTruthy();
    expect(screen.getByLabelText("Restore purchases")).toBeTruthy();
    // Status v3 is what tells the app it may sell.
    expect(world.platform.statusQueries.at(-1)?.get("entitlementSourceVersion")).toBe("3");
  });

  it("never shows the free set-up while a new plan's billing status is on its way", async () => {
    await openPlans();
    let answer = () => {};
    world.account.statusHeld = new Promise<void>((resolve) => { answer = resolve; });
    world.account.startRefusal = { status: 503, error: "busy" };
    await press("Subscribe for $19.99/month");

    // 6.1 stays busy until status shows the plan: nothing else is on screen meanwhile.
    expect(world.account.plan).not.toBeNull();
    expect(screen.queryByText(/Free computers/)).toBeNull();
    expect(screen.queryByLabelText("Choose a paid plan")).toBeNull();
    expect(screen.getByLabelText("Subscribe for $19.99/month").props.accessibilityState).toEqual(expect.objectContaining({ busy: true }));

    await act(async () => { answer(); });
    await settle();
    expect(screen.getByRole("header", { name: "Set up your computer" })).toBeTruthy();
    expect(screen.getByText("Matrix can’t start new computers right now. Try again in a few minutes.")).toBeTruthy();
  });

  it("buys Starter, then builds the computer in the region it was bought for", async () => {
    await openPlans();
    await press("Subscribe for $19.99/month");

    expect(world.platform.intents).toEqual([{ kind: "plan", planSlug: "matrix_starter", regionSlug: "region_hil", intentId: world.platform.intentId(1) }]);
    expect(world.storeKit.finished).toHaveLength(1);
    expect(world.account.plan).toEqual({ planSlug: "matrix_starter", regionSlug: "region_hil" });
    expect(world.account.starts).toEqual(["paid"]);
    expect(screen.getByRole("header", { name: "Building your computer" })).toBeTruthy();
  });

  it("swaps the button to Set up when Free is picked, and starts the free computer", async () => {
    await openPlans();
    fireEvent.press(screen.getByLabelText("Free, $0"));
    expect(screen.queryByText(/Renews automatically/)).toBeNull();
    await press("Set up");

    expect(world.platform.intents).toEqual([]);
    expect(world.account.starts).toEqual(["free"]);
    expect(screen.getByRole("header", { name: "Building your computer" })).toBeTruthy();
  });

  it("moves the computer to another region the plan is sold in, and the machine follows", async () => {
    mockTimeZone = "Europe/Berlin";
    await openPlans();
    expect(screen.getByText("Runs in Falkenstein, Germany · Closest")).toBeTruthy();

    await press("Change region");
    const sheet = screen.getByTestId("paywall-region-sheet");
    expect(within(sheet).getAllByRole("radio").map((option) => option.props.accessibilityLabel)).toEqual([
      "Falkenstein, Germany, closest",
      "Ashburn, Virginia",
      "Hillsboro, Oregon",
    ]);
    await press("Hillsboro, Oregon");

    expect(screen.queryByTestId("paywall-region-sheet")).toBeNull();
    expect(screen.getByText("Runs in Hillsboro, Oregon")).toBeTruthy();
    expect(screen.getByLabelText("Starter, $19.99/month, 3 vCPU · 4 GB RAM · 80 GB disk")).toBeTruthy();
    // Max is sold only in Falkenstein.
    fireEvent.press(screen.getByLabelText(/^Max/));
    expect(screen.getByText("Runs in Falkenstein, Germany · Closest")).toBeTruthy();
    await press("Subscribe for $99.99/month");
    expect(world.platform.intents).toEqual([{ kind: "plan", planSlug: "matrix_max", regionSlug: "region_fsn1", intentId: world.platform.intentId(1) }]);
  });

  it("goes back to the set-up screen", async () => {
    await openPlans();
    await press("Back");
    expect(screen.getByRole("header", { name: "Set up your free computer" })).toBeTruthy();
  });
});

describe("other ways into 6.1", () => {
  it.each([
    ["3.4 free computers at capacity (J3)", () => { world.account.startRefusal = { status: 503, error: "busy" }; }, "Choose a paid plan"],
    ["3.7 invite-only (J4)", () => { world.account.free = "invite_required"; }, "Choose a paid plan"],
    ["no active plan (J2)", () => { world.account.free = "none"; }, "Choose a plan"],
  ] as const)("%s, with no free plan to pick", async (_name, arrange, label) => {
    arrange();
    await openGate();
    if (world.account.startRefusal) await press("Set up");
    await press(label);

    expect(planOptions().map(([name]) => name)).toEqual([
      "Starter, $19.99/month, 3 vCPU · 4 GB RAM · 80 GB disk",
      "Builder, $49.99/month, 8 vCPU · 16 GB RAM · 320 GB disk",
      "Max, $99.99/month, 12 vCPU · 24 GB RAM · 480 GB disk",
    ]);
  });

  it("opens 6.1 straight away when Billing's See plans sent the owner here (7.3b), once", async () => {
    world.account.free = "none";
    mockParams = { plans: "open" };
    await openGate();
    expect(screen.getByRole("header", { name: "Choose your computer" })).toBeTruthy();

    await press("Back");
    await settle();
    expect(screen.queryByRole("header", { name: "Choose your computer" })).toBeNull();
    expect(screen.getByLabelText("Choose a plan")).toBeTruthy();
  });

  it("shows the support address to copy when mail can't open", async () => {
    world.account.free = "none";
    jest.spyOn(Linking, "openURL").mockRejectedValue(new Error("Unable to open URL"));
    await openGate();
    const item = screen.getAllByLabelText("Contact support").find((element) => element.props.accessibilityRole === "menuitem");
    fireEvent.press(item!);
    await settle();

    expect(Alert.alert).toHaveBeenCalledWith("Contact support", "Email us at support@matrix-os.com.", expect.any(Array));
    const buttons = (Alert.alert as jest.Mock).mock.calls.at(-1)![2] as Array<{ text: string; onPress?: () => void }>;
    buttons.find((button) => button.text === "Copy address")!.onPress!();
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith("support@matrix-os.com");
  });

  it("reopens with a paid plan picked when Free, picked on 3.1, is no longer on offer (3.4)", async () => {
    await openPlans();
    fireEvent.press(screen.getByLabelText("Free, $0"));
    world.account.startRefusal = { status: 503, error: "busy" };
    await press("Set up");
    expect(world.account.starts).toEqual([]);
    await press("Choose a paid plan");

    expect(planOptions().find(([, checked]) => checked)?.[0]).toMatch(/^Starter/);
    expect(screen.getByLabelText("Subscribe for $19.99/month")).toBeTruthy();
  });

  it("offers no paid plan while purchases are off for this account", async () => {
    world.platform.canPurchaseInApp = false;
    await openGate();

    expect(screen.getByRole("header", { name: "Set up your free computer" })).toBeTruthy();
    expect(screen.queryByLabelText("See paid plans")).toBeNull();
  });

  it("holds the loading screen until billing status answers, so no screen changes under the owner", async () => {
    let answer = () => {};
    world.account.statusHeld = new Promise<void>((resolve) => { answer = resolve; });
    world.account.free = "none";
    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_ash" };
    await openGate();

    expect(screen.getByTestId("journey-loading")).toBeTruthy();
    expect(screen.queryByRole("header")).toBeNull();
    await act(async () => { answer(); });
    await settle();
    expect(screen.getByRole("header", { name: "Set up your computer" })).toBeTruthy();
  });

  it("goes on without billing status when it never answers", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate", "queueMicrotask"] });
    try {
      world.account.statusHeld = new Promise<void>(() => undefined);
      await openGate();
      expect(screen.getByTestId("journey-loading")).toBeTruthy();

      await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
      await settle();
      expect(screen.getByRole("header", { name: "Set up your free computer" })).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("offers no paid plan when billing status cannot be read, and still sets up the free computer", async () => {
    world.account.statusDown = true;
    await openGate();

    expect(screen.queryByLabelText("See paid plans")).toBeNull();
    await press("Set up");
    expect(world.account.starts).toEqual(["free"]);
  });

  it("shows no price or purchase on Android, and asks nothing about plans there", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    world.account.free = "invite_required";
    await openGate();

    expect(screen.getByRole("header", { name: "Free computers are invite-only for now" })).toBeTruthy();
    expect(screen.queryByLabelText("Choose a paid plan")).toBeNull();
    expect(world.account.statusChecks).toBe(0);
  });
});

describe("one purchase at a time", () => {
  it("keeps the buy button busy while Apple's sheet is open, so a second tap buys nothing", async () => {
    world.storeKit.next = "no_result";
    mockHeld.set(10_000, []);
    await openPlans();
    await press("Subscribe for $19.99/month");

    const button = screen.getByLabelText("Subscribe for $19.99/month");
    expect(button.props.accessibilityState).toEqual(expect.objectContaining({ busy: true, disabled: true }));
    expect(screen.getByLabelText("Restore purchases").props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    await press("Subscribe for $19.99/month");
    expect(world.platform.intents).toHaveLength(1);
    expect(world.storeKit.requests).toHaveLength(1);

    await act(async () => { for (const release of mockHeld.get(10_000)!) release(); });
    await settle();
    expect(screen.getByRole("header", { name: "Purchase pending" })).toBeTruthy();
  });
});

describe("after Apple's sheet", () => {
  it("returns to 6.1 with no message when the sheet is cancelled", async () => {
    world.storeKit.next = "cancel";
    await openPlans();
    await press("Subscribe for $19.99/month");

    expect(screen.getByRole("header", { name: "Choose your computer" })).toBeTruthy();
    expect(world.platform.transactions).toEqual([]);
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("waits for Ask to Buy (6.3), then builds once a parent approves", async () => {
    world.storeKit.next = "ask_to_buy";
    // The 5 s checks wait, so only Check again asks.
    mockHeld.set(5_000, []);
    // The root keeps StoreKit's listener running for the whole session.
    const stop = startAppStoreTransactionListener({ getToken: world.getToken });
    try {
      await openPlans();
      await press("Subscribe for $19.99/month");
      expect(screen.getByRole("header", { name: "Purchase pending" })).toBeTruthy();
      expect(screen.getByText("The App Store hasn’t finished this purchase yet. If it needs approval, from a family organizer or your bank, it goes through once it’s approved. We’ll start building your computer then.")).toBeTruthy();

      await press("Check again");
      expect(screen.getByRole("header", { name: "Purchase pending" })).toBeTruthy();
      expect(world.account.starts).toEqual([]);

      await act(async () => { world.storeKit.approve(); });
      await settle();
      await press("Check again");
      expect(world.account.starts).toEqual(["paid"]);
      expect(screen.getByRole("header", { name: "Building your computer" })).toBeTruthy();
    } finally {
      stop();
    }
  });

  it("shows 6.4 while the server cannot confirm a charge, and builds once it does", async () => {
    world.platform.defaultAnswer = () => ({ http: 502, body: "<html>Bad gateway</html>" });
    // 6.4 asks every 5 s; the test lets one check through after the plan arrives.
    mockHeld.set(5_000, []);
    await openPlans();
    await press("Subscribe for $19.99/month");

    expect(screen.getByRole("header", { name: "Confirming your purchase" })).toBeTruthy();
    expect(screen.getByText("Your payment went through. This only takes a few seconds.")).toBeTruthy();
    expect(screen.queryByText(/haven’t been charged/)).toBeNull();
    expect(world.storeKit.finished).toEqual([]);

    // Apple's notification reaches the server: the plan is the owner's.
    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_hil" };
    await act(async () => { for (const release of mockHeld.get(5_000)!) release(); });
    await settle();
    expect(mockWaits).toContain(5_000);
    expect(world.account.starts).toEqual(["paid"]);
    expect(screen.getByRole("header", { name: "Building your computer" })).toBeTruthy();
  });

  it("says nothing was charged when StoreKit proves it (6.5), and tries again or goes back", async () => {
    world.storeKit.next = "fail";
    world.storeKit.failCode = "item-unavailable";
    await openPlans();
    await press("Subscribe for $19.99/month");

    expect(screen.getByRole("header", { name: "Purchase didn’t go through" })).toBeTruthy();
    expect(screen.getByText("You haven’t been charged. Try again, or go back and pick another plan.")).toBeTruthy();
    world.storeKit.next = "buy";
    await press("Try again");
    expect(world.platform.intents).toHaveLength(2);
    expect(screen.getByRole("header", { name: "Building your computer" })).toBeTruthy();
  });

  it("goes back to 6.1 from 6.5 with the plan still picked", async () => {
    world.storeKit.next = "fail";
    await openPlans();
    fireEvent.press(screen.getByLabelText(/^Builder/));
    await press("Subscribe for $49.99/month");
    await press("Back to plans");

    expect(planOptions().find(([, checked]) => checked)?.[0]).toMatch(/^Builder/);
  });

  it("explains a full region before Apple is asked to charge", async () => {
    world.platform.intentRefusal = "capacity_unavailable";
    await openPlans();
    await press("Subscribe for $19.99/month");

    expect(screen.getByText("That region is full right now. Pick another region, or try again later.")).toBeTruthy();
    expect(world.storeKit.requests).toEqual([]);
  });

  it("sends the owner to support, never to 'not charged', when the server refuses a charge", async () => {
    world.platform.defaultAnswer = () => ({ refuse: "invalid_purchase" });
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await openPlans();
    await press("Subscribe for $19.99/month");

    expect(screen.getByRole("header", { name: "We couldn’t finish your purchase" })).toBeTruthy();
    expect(screen.queryByText(/haven’t been charged/)).toBeNull();
    expect(world.storeKit.finished).toEqual([]);
    await press("Contact support");
    expect(openURL).toHaveBeenCalledWith("mailto:support@matrix-os.com");
  });

  it("says a subscription belongs to another Matrix account (6.6b), and offers to switch", async () => {
    world.platform.defaultAnswer = () => ({ refuse: "linked_to_another_account" });
    await openPlans();
    await press("Subscribe for $19.99/month");

    expect(screen.getByRole("header", { name: "This App Store subscription belongs to another Matrix account" })).toBeTruthy();
    // The other account may have been deleted: signing in is not the only way out.
    expect(screen.getByText("Sign in with that account to use it, or contact support.")).toBeTruthy();
    expect(screen.getAllByLabelText("Contact support").filter((element) => element.props.accessibilityRole !== "menuitem")).toHaveLength(1);
    await press("Use another account");
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  it("shows a plan billed on the web read-only (6.8) and goes back", async () => {
    world.platform.intentRefusal = "billed_elsewhere";
    await openPlans();
    await press("Subscribe for $19.99/month");

    expect(screen.getByRole("header", { name: "This account is billed on the web" })).toBeTruthy();
    expect(screen.queryByText(/\$|matrix-os\.com/)).toBeNull();
    await press("Back");
    expect(screen.getByRole("header", { name: "Set up your free computer" })).toBeTruthy();
  });
});

describe("loading the plans", () => {
  it("says the plans didn't load (6.7a) when StoreKit has none, and tries again", async () => {
    const prices = new Map(world.storeKit.prices);
    world.storeKit.prices.clear();
    await openGate();
    await press("See paid plans");
    expect(screen.getByRole("header", { name: "Plans didn’t load" })).toBeTruthy();

    for (const [sku, price] of prices) world.storeKit.prices.set(sku, price);
    await press("Try again");
    expect(screen.getByRole("header", { name: "Choose your computer" })).toBeTruthy();
  });

  it("says purchases are turned off (6.7b) when they were switched off since the gate loaded", async () => {
    await openGate();
    world.platform.canPurchaseInApp = false;
    await press("See paid plans");

    expect(screen.getByRole("header", { name: "Purchases are turned off" })).toBeTruthy();
    await press("Back");
    expect(screen.getByRole("header", { name: "Set up your free computer" })).toBeTruthy();
  });
});

describe("Restore purchases on 6.1 (J7)", () => {
  it("says there is nothing to restore (6.6a) and stays on 6.1", async () => {
    await openPlans();
    await press("Restore purchases");

    expect(Alert.alert).toHaveBeenCalledWith("Nothing to restore", "This Apple Account has no Matrix subscription to restore.");
    expect(screen.getByRole("header", { name: "Choose your computer" })).toBeTruthy();
  });

  it("builds the computer of a restored plan", async () => {
    await openPlans();
    // Bought outside the app; Restore claims it for this account.
    const bought = world.storeKit.boughtOutsideApp("com.matrixos.mobile.plan.builder.monthly");
    world.platform.claimOnRestore.add(bought.transactionId);
    world.platform.restoreAnswer = { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0 };
    world.account.plan = { planSlug: "matrix_builder", regionSlug: "region_hel1" };
    await press("Restore purchases");

    expect(world.platform.restores).toHaveLength(1);
    expect(world.account.starts).toEqual(["paid"]);
    expect(screen.getByRole("header", { name: "Building your computer" })).toBeTruthy();
  });

  it("keeps the region picked on 6.1 for a restored plan that has none yet", async () => {
    mockTimeZone = "Europe/Berlin";
    await openPlans();
    fireEvent.press(screen.getByLabelText(/^Builder/));
    await press("Change region");
    await press("Helsinki, Finland");
    const bought = world.storeKit.boughtOutsideApp("com.matrixos.mobile.plan.builder.monthly");
    world.platform.claimOnRestore.add(bought.transactionId);
    world.platform.restoreAnswer = { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0 };
    world.account.free = "none";
    world.account.plan = { planSlug: "matrix_builder", regionSlug: null };
    await press("Restore purchases");

    expect(screen.getByRole("header", { name: "Choose where your computer runs" })).toBeTruthy();
    expect(planOptions()).toEqual([
      ["Falkenstein, Germany, closest", false],
      ["Helsinki, Finland", true],
    ]);
  });

  it("says purchases still being confirmed finish later", async () => {
    world.storeKit.boughtOutsideApp("com.matrixos.mobile.credit.usd5");
    world.platform.defaultAnswer = () => "pending";
    world.platform.restoreAnswer = { restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 1 };
    await openPlans();
    await press("Restore purchases");

    expect(Alert.alert).toHaveBeenCalledWith(
      "Still confirming",
      "Some purchases are still being confirmed. They finish on their own the next time you open Matrix.",
    );
  });

  it("shows 6.6b when the restored subscription belongs to another account", async () => {
    world.storeKit.boughtOutsideApp("com.matrixos.mobile.plan.starter.monthly");
    world.platform.defaultAnswer = () => ({ refuse: "linked_to_another_account" });
    world.platform.restoreAnswer = { restored: 0, linkedElsewhere: 1, nothingFound: 0, pending: 0 };
    await openPlans();
    await press("Restore purchases");

    expect(screen.getByRole("header", { name: "This App Store subscription belongs to another Matrix account" })).toBeTruthy();
  });
});

describe("an App Store plan with no computer yet", () => {
  beforeEach(() => {
    world.account.free = "none";
  });

  it("asks where a plan bought without a region runs (6.1's region step), then builds there", async () => {
    mockTimeZone = "Europe/Helsinki";
    world.account.plan = { planSlug: "matrix_builder", regionSlug: null };
    await openGate();

    expect(screen.getByRole("header", { name: "Choose where your computer runs" })).toBeTruthy();
    expect(screen.getAllByRole("radio").map((option) => [option.props.accessibilityLabel, option.props.accessibilityState?.checked])).toEqual([
      ["Falkenstein, Germany", false],
      ["Helsinki, Finland, closest", true],
    ]);
    fireEvent.press(screen.getByLabelText("Falkenstein, Germany"));
    await press("Continue");

    expect(world.account.regionChoices).toEqual(["region_fsn1"]);
    expect(world.account.starts).toEqual(["paid"]);
    expect(screen.getByRole("header", { name: "Building your computer" })).toBeTruthy();
  });

  it("says a full region is full and lets the owner pick another", async () => {
    world.account.plan = { planSlug: "matrix_builder", regionSlug: null };
    world.account.regionRefusal = "capacity_unavailable";
    await openGate();
    await press("Continue");

    expect(screen.getByText("That region is full right now. Pick another region.")).toBeTruthy();
    expect(world.account.starts).toEqual([]);
    expect(screen.getByLabelText("Continue").props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
  });

  it("treats a plan Apple stopped renewing as no plan: the free set-up, with paid plans on offer", async () => {
    world.account.free = "eligible";
    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_ash" };
    world.account.planStatus = "canceled";
    await openGate();

    expect(screen.getByRole("header", { name: "Set up your free computer" })).toBeTruthy();
    expect(screen.queryByText("Your plan is active. Set up your computer to start using it.")).toBeNull();
    await press("See paid plans");
    // Ask to Buy: the ended plan is not mistaken for the new one.
    world.storeKit.next = "ask_to_buy";
    mockHeld.set(5_000, []);
    await press("Subscribe for $19.99/month");
    expect(screen.getByRole("header", { name: "Purchase pending" })).toBeTruthy();
    await press("Check again");
    expect(screen.getByRole("header", { name: "Purchase pending" })).toBeTruthy();
    expect(world.account.starts).toEqual([]);
  });

  it("sets up the paid computer, never a free one, when its build has to be started again", async () => {
    world.account.plan = { planSlug: "matrix_starter", regionSlug: "region_ash" };
    world.account.startRefusal = { status: 503, error: "busy" };
    await openGate();

    expect(screen.getByRole("header", { name: "Set up your computer" })).toBeTruthy();
    expect(screen.queryByTestId("free-plan-includes")).toBeNull();
    expect(screen.queryByLabelText("See paid plans")).toBeNull();
    await press("Set up");
    expect(screen.getByText("Matrix can’t start new computers right now. Try again in a few minutes.")).toBeTruthy();
    expect(screen.queryByText(/Free computers/)).toBeNull();
  });
});
