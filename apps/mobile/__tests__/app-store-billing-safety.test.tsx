// Native Mobile (iOS) Billing for App Store owners, spec 2796 J8–J12 and J14:
// Billing never sells a computer it cannot deliver, says only what is true of
// who bills the owner, and Delete account says nothing about billing before it
// knows. The real Settings › Billing and Delete account screens, with StoreKit
// faked at expo-iap's native module and the platform faked at `fetch`.
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { Alert, Linking, Platform, type AlertButton } from "react-native";
import { matrixAppStorePlanProductId, type MatrixHostedBillingPlanSlug, type MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";

import { createPaywallWorld, type PaywallWorld } from "./app-store-paywall-world";

const mockReplace = jest.fn();
const mockRouter = { replace: (...args: unknown[]) => mockReplace(...args), push: jest.fn(), back: jest.fn() };
const mockNavigation = { name: "navigation container" };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useNavigationContainerRef: () => mockNavigation }));
// Where See plans lands is checked with Expo Router's own navigators in index-route-navigation.test.tsx.
const mockShowGate = jest.fn();
jest.mock("@/lib/root-navigation", () => ({ showGateFromRoot: (...args: unknown[]) => mockShowGate(...args) }));
/** The user the session token names: Clerk can sign another account in while Restore asks. */
let mockTokenUser = "user_a";
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => (require("./app-store-test-world") as typeof import("./app-store-test-world")).sessionToken(mockTokenUser) }),
  getClerkInstance: () => ({ user: { id: "user_a", primaryEmailAddress: { emailAddress: "owner@example.com" } } }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@expo/ui/swift-ui", () => require("./account-menu-test-utils").swiftUiMenuMock());
jest.mock("@expo/ui/swift-ui/modifiers", () => ({
  ...require("./account-menu-test-utils").swiftUiModifiersMock(),
  presentationBackground: () => ({ $type: "presentationBackground" }),
}));
jest.mock("@expo/ui", () => {
  const { Pressable, View } = jest.requireActual("react-native") as typeof import("react-native");
  return {
    BottomSheet: ({ isPresented, children, testID, onDismiss }: { isPresented: boolean; children: ReactNode; testID?: string; onDismiss?: () => void }) =>
      isPresented ? <View testID={testID}>{children}<Pressable accessibilityLabel="Swipe the sheet away" onPress={onDismiss} /></View> : null,
    RNHostView: ({ children }: { children: ReactNode }) => children,
  };
});
jest.mock("@/lib/app-store/storekit", () => ({
  ...jest.requireActual("@/lib/app-store/storekit"),
  defaultSleep: () => new Promise<void>((resolve) => setImmediate(resolve)),
}));

// The credit balance comes from the computer's gateway, not the platform: its reading is given here.
const mockCredit = { balanceMicrousd: 18_400_000 as number | null, refetch: jest.fn() };
jest.mock("@/lib/queries/use-matrix-credit-balance", () => ({
  useMatrixCreditBalance: () => ({
    balanceMicrousd: mockCredit.balanceMicrousd,
    label: mockCredit.balanceMicrousd === null ? null : `$${(mockCredit.balanceMicrousd / 1_000_000).toFixed(2)}`,
    isPending: false,
    isError: false,
    refetch: () => mockCredit.refetch(),
  }),
}));
// The v1 screen's hook (the fallback); this suite covers what status v2 shows.
jest.mock("@/lib/queries/use-settings-billing", () => ({
  useSettingsBilling: () => ({
    billing: {
      entitlement: { source: "stripe", planSlug: "matrix_builder", status: "active", portalAvailable: true, billingInterval: "monthly" },
      access: { runtimeProxyAllowed: true, reason: "active" },
    },
    isPending: false,
    isError: false,
    openPortal: jest.fn(),
    isOpeningPortal: false,
  }),
}));
const mockAccountDeletion = {
  enabled: true,
  status: { status: "none", erasesAfter: null, completesBy: null, billingStopped: false } as {
    status: string; erasesAfter: string | null; completesBy: string | null; billingStopped: boolean;
  },
  isPending: false,
  isError: false,
  reload: jest.fn(),
  schedule: jest.fn(),
  isScheduling: false,
  cancel: jest.fn(),
  isCancelling: false,
};
jest.mock("@/lib/queries/use-account-deletion", () => ({
  useAccountDeletion: () => mockAccountDeletion,
  useAccountExport: () => ({
    files: null, instructions: [], hasMoreFiles: false, loadFiles: jest.fn(), loadMoreFiles: jest.fn(),
    isLoadingFiles: false, fetchRecords: jest.fn(), isFetchingRecords: false,
  }),
}));

import BillingSettingsScreen from "../app/settings-detail/billing";
import DeleteAccountScreen from "../app/settings-detail/delete-account";

let world: PaywallWorld;
const clients: QueryClient[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  mockTokenUser = "user_a";
  mockCredit.balanceMicrousd = 18_400_000;
  mockCredit.refetch.mockResolvedValue(undefined);
  world = createPaywallWorld();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
});
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  world.dispose();
  jest.restoreAllMocks();
});

/** The owner holds this App Store plan: StoreKit has its subscription and the server its entitlement. */
function ownsPlan(planSlug: MatrixHostedBillingPlanSlug, regionSlug: MatrixHostedBillingRegionSlug = "region_fsn1") {
  const purchase = world.storeKit.charge(matrixAppStorePlanProductId(planSlug)!, world.ownerToken);
  world.storeKit.unfinished.delete(purchase.transactionId);
  world.account.plan = { planSlug, regionSlug };
  world.account.computer = true;
  return purchase;
}

/** React Query tells observers on a timer (`setTimeout(0)`), so each round waits one timer turn. */
async function settle(rounds = 12) {
  for (let round = 0; round < rounds; round += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
}

async function show(element: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
  await settle();
}

/** Presses the one control with this label on screen. */
async function press(label: string) {
  const matches = screen.getAllByLabelText(label);
  expect(matches).toHaveLength(1);
  fireEvent.press(matches[0]!);
  await settle();
}

/** A computer built as Max: a plan change since has not resized it. */
const MAX_COMPUTER = { vcpus: 12, memoryGb: 24, diskGb: 480 };

function options(within_: ReturnType<typeof within>) {
  return within_.getAllByRole("radio").map((option) => [option.props.accessibilityLabel, option.props.accessibilityState?.checked]);
}


const pressDelete = () => press("Delete account");
/** The message of the last alert, as the owner reads it. */
const lastAlert = () => (Alert.alert as jest.Mock).mock.calls.at(-1)!.slice(0, 2);

describe("7.1 describes the computer that runs, and 7.2 sells no bigger one (H2)", () => {
  it("names the computer as it runs, not the plan's size, after a plan change", async () => {
    ownsPlan("matrix_starter");
    world.account.computerSize = MAX_COMPUTER;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("12 vCPU · 24 GB RAM · 480 GB disk")).toBeTruthy();
    expect(screen.queryByText("2 vCPU · 4 GB RAM · 80 GB disk")).toBeNull();
  });

  it("offers only plans that fit the computer, and no Change plan when none does", async () => {
    ownsPlan("matrix_builder");
    await show(<BillingSettingsScreen />);
    expect(screen.getByText("Move to Starter")).toBeTruthy();
    await press("Change plan");

    expect(options(within(screen.getByTestId("change-plan-sheet"))).map(([label]) => label)).toEqual([
      "Starter, $19.99/month, 2 vCPU · 4 GB RAM · 80 GB disk",
      "Builder, current plan, $49.99/month, 8 vCPU · 16 GB RAM · 320 GB disk",
    ]);
  });

  it("hides Change plan and the computer line until status names where the computer runs", async () => {
    ownsPlan("matrix_max");
    world.account.computer = false;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Max")).toBeTruthy();
    expect(screen.queryByLabelText("Change plan")).toBeNull();
    expect(screen.queryByText(/vCPU/)).toBeNull();
  });
});

describe("7.2 refusals before Apple charges keep the sheet open (M2)", () => {
  beforeEach(() => {
    ownsPlan("matrix_starter");
    world.account.computerSize = MAX_COMPUTER;
  });

  it.each([
    ["billed_by_app_store", "Plan not changed", "Your plan is billed to a different Apple Account, or it changed since this page opened. Check Manage subscription, then try again."],
    ["capacity_unavailable", "Plan not changed", "This plan isn’t available where your computer runs right now. Try again later."],
    ["rate_limited", "Purchase didn’t go through", "You’ve tried a few times. Wait a few minutes, then try again."],
    ["unavailable", "Purchase didn’t go through", "The App Store purchase couldn’t start. You haven’t been charged. Try again later."],
  ] as const)("%s", async (code, title, message) => {
    world.platform.intentRefusal = code;
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    await press("Upgrade for $49.99/month");

    expect(lastAlert()).toEqual([title, message]);
    expect(screen.getByTestId("change-plan-sheet")).toBeTruthy();
    expect(world.storeKit.requests).toEqual([]);
  });

  it("turns the plans and the button off while Apple's sheet is open", async () => {
    let answer = () => {};
    world.storeKit.respond = (sku, token) => new Promise((resolve) => {
      answer = () => resolve(world.storeKit.charge(sku, token));
    });
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    fireEvent.press(screen.getByLabelText("Upgrade for $49.99/month"));
    await settle();

    const sheet = within(screen.getByTestId("change-plan-sheet"));
    for (const option of sheet.getAllByRole("radio")) {
      expect(option.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    }
    expect(sheet.getByLabelText("Upgrade for $49.99/month").props.accessibilityState).toEqual(expect.objectContaining({ busy: true }));
    await act(async () => { answer(); });
    await settle();
  });
});

describe("7.2 says what a purchase did once", () => {
  it("leaves it to the reopened sheet when the owner closed 7.2 and tapped the same plan again", async () => {
    ownsPlan("matrix_starter");
    world.account.computerSize = MAX_COMPUTER;
    let answer = () => {};
    world.storeKit.respond = (sku, token) => new Promise((resolve) => {
      answer = () => resolve(world.storeKit.charge(sku, token));
    });
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    await press("Upgrade for $49.99/month");
    await press("Swipe the sheet away");
    await press("Change plan");
    // Joins the purchase on screen: Apple is not asked again.
    await press("Upgrade for $49.99/month");
    const checksBefore = world.account.statusChecks;
    await act(async () => { answer(); });
    await settle();

    expect(world.storeKit.requests).toHaveLength(1);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("change-plan-sheet")).toBeNull();
    expect(world.account.statusChecks - checksBefore).toBe(1);
  });
});

describe("7.5 says only what happened to the credit", () => {
  beforeEach(() => ownsPlan("matrix_starter"));

  it("never says Credit added while the server has not confirmed the charge", async () => {
    world.platform.defaultAnswer = () => ({ http: 502, body: "<html>Bad gateway</html>" });
    await show(<BillingSettingsScreen />);
    await press("Buy credit");
    await press("Buy for $10.00");

    expect(lastAlert()).toEqual(["Confirming your purchase", "Your payment went through. It shows here in a few minutes."]);
    expect(screen.queryByText("Credit added")).toBeNull();
    expect(screen.queryByTestId("buy-credit-sheet")).toBeNull();
  });

  it("says a purchase waits for approval, in words true for a family organizer or a bank", async () => {
    world.storeKit.next = "ask_to_buy";
    await show(<BillingSettingsScreen />);
    await press("Buy credit");
    await press("Buy for $10.00");

    expect(lastAlert()[0]).toBe("Purchase pending");
    expect(lastAlert()[1]).toMatch(/family organizer or your bank/);
  });

  it("offers support when Apple charged and the server refused the credit", async () => {
    world.platform.defaultAnswer = () => ({ refuse: "invalid_purchase" });
    await show(<BillingSettingsScreen />);
    await press("Buy credit");
    await press("Buy for $10.00");

    const buttons = (Alert.alert as jest.Mock).mock.calls.at(-1)![2] as Array<{ text: string }>;
    expect(buttons.map((button) => button.text)).toEqual(["Not now", "Contact support"]);
  });
});

describe("Billing's other states", () => {
  it("shows Loading until status v2 answers", async () => {
    ownsPlan("matrix_starter");
    let answer = () => {};
    world.account.statusHeld = new Promise<void>((resolve) => { answer = resolve; });
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByLabelText("Manage subscription")).toBeNull();
    await act(async () => { answer(); });
    await settle();
    expect(screen.getByLabelText("Manage subscription")).toBeTruthy();
  });

  it("shows a plan paused by Apple's billing retry with no grace date, and how to fix payment", async () => {
    ownsPlan("matrix_starter");
    world.account.planStatus = "past_due";
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Your App Store payment didn’t go through")).toBeTruthy();
    expect(screen.getByText("Paused")).toBeTruthy();
    expect(screen.queryByText("Apple couldn’t renew your plan")).toBeNull();
    expect(screen.queryByLabelText("Buy credit")).toBeNull();
    await press("Update payment method");
    expect(world.storeKit.manageSheets).toBe(1);
  });

  it("sells nothing when purchases are off for this account, and still manages the plan", async () => {
    ownsPlan("matrix_builder");
    world.platform.canPurchaseInApp = false;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Builder")).toBeTruthy();
    expect(screen.queryByText(/\$/)).toBeNull();
    expect(screen.queryByLabelText("Change plan")).toBeNull();
    expect(screen.queryByLabelText("Buy credit")).toBeNull();
    expect(screen.getByLabelText("Manage subscription")).toBeTruthy();
  });

  it("sells no credit once the plan ended (7.3b)", async () => {
    ownsPlan("matrix_starter");
    world.account.planStatus = "canceled";
    await show(<BillingSettingsScreen />);

    expect(screen.queryByLabelText("Buy credit")).toBeNull();
  });

  it("shows a plan Matrix granted without who bills it", async () => {
    world.account.grantedPlan = "matrix_builder";
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Builder")).toBeTruthy();
    expect(screen.getByText("This plan can’t be changed in this app.")).toBeTruthy();
    expect(screen.queryByText(/Billed by|Outside the App Store|billed on the web/)).toBeNull();
  });

  it("names a plan outside the catalog neutrally", async () => {
    world.account.grantedPlan = "internal";
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Your plan")).toBeTruthy();
    expect(screen.queryByText(/internal/i)).toBeNull();
  });

  it("shows a web plan that ended as ended, and sends the owner to plans", async () => {
    world.account.free = "none";
    world.account.webPlan = "matrix_builder";
    world.account.webPlanStatus = "canceled";
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Your Builder plan has ended")).toBeTruthy();
    expect(screen.getByText("Ended")).toBeTruthy();
    await press("See plans");
    expect(mockShowGate).toHaveBeenCalledWith(mockNavigation, { plans: "open" });
  });
});

describe("Billing's Restore purchases (J7)", () => {
  const counts = (some: Record<string, number>) => ({ restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0, ...some });

  it("names this account before it links a purchase that has none, and links it only after a yes", async () => {
    world.account.free = "eligible";
    world.account.computer = true;
    world.storeKit.boughtOutsideApp(matrixAppStorePlanProductId("matrix_builder")!);
    world.platform.restoreAnswer = (claim) => counts(claim ? { restored: 1 } : { unclaimed: 1 });
    await show(<BillingSettingsScreen />);
    await press("Restore purchases");

    const [title, message, buttons] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
    expect(title).toBe("Restore to this account?");
    expect(message).toMatch(/owner@example\.com/);
    await act(async () => { (buttons as AlertButton[]).find((button) => button.text === "Restore")!.onPress?.(); });
    await settle();

    expect(world.platform.restores.map((sent) => sent.claim)).toEqual([undefined, true]);
    expect(Alert.alert).toHaveBeenLastCalledWith("Purchases restored", "Your App Store purchases are on this account.");
  });

  it("says Restore didn't go through when another account signed in before the yes was sent, and links nothing", async () => {
    world.account.free = "eligible";
    world.account.computer = true;
    world.storeKit.boughtOutsideApp(matrixAppStorePlanProductId("matrix_builder")!);
    world.platform.restoreAnswer = (claim) => counts(claim ? { restored: 1 } : { unclaimed: 1 });
    await show(<BillingSettingsScreen />);
    await press("Restore purchases");

    mockTokenUser = "user_b";
    const [, , buttons] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
    await act(async () => { (buttons as AlertButton[]).find((button) => button.text === "Restore")!.onPress?.(); });
    await settle();

    expect(world.platform.restores.map((sent) => sent.claim)).toEqual([undefined]);
    expect(Alert.alert).toHaveBeenLastCalledWith("Couldn’t restore purchases", "Check your connection, then try again.");
  });

  it("says Apple took a payment it couldn't apply, and offers Contact support", async () => {
    world.account.free = "eligible";
    world.account.computer = true;
    world.storeKit.boughtOutsideApp(matrixAppStorePlanProductId("matrix_builder")!);
    world.platform.restoreAnswer = counts({ notApplied: 1 });
    await show(<BillingSettingsScreen />);
    await press("Restore purchases");

    const [title, message, buttons] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
    expect(title).toBe("We couldn’t finish your purchase");
    expect(message).toMatch(/Apple took the payment/);
    expect((buttons as AlertButton[]).map((button) => button.text)).toEqual(["Not now", "Contact support"]);
  });
});

describe("Delete account says what deletion does to billing only once it knows (H1, M1)", () => {
  const APPLE = "Your account, computers and personal data will be permanently removed after five days. Apple keeps billing your subscription until you cancel it in the App Store.";
  const STRIPE = "Your account, computers and personal data will be permanently removed after five days. Billing stops now and does not restart if you cancel.";

  afterEach(() => {
    mockAccountDeletion.status = { status: "none", erasesAfter: null, completesBy: null, billingStopped: false };
  });

  it("holds the consequences and Delete until status v2 answers, then says Apple keeps billing", async () => {
    ownsPlan("matrix_starter");
    let answer = () => {};
    world.account.statusHeld = new Promise<void>((resolve) => { answer = resolve; });
    await show(<DeleteAccountScreen />);

    expect(screen.getByTestId("account-billing-loading")).toBeTruthy();
    expect(screen.queryByText("Billing stops right away")).toBeNull();
    expect(screen.queryByLabelText("Delete account")).toBeNull();
    await act(async () => { answer(); });
    await settle();
    await pressDelete();
    expect(lastAlert()).toEqual(["Delete your account?", APPLE]);
  });

  it("says Apple may keep billing, and offers Manage subscription, when status v2 cannot be read", async () => {
    ownsPlan("matrix_starter");
    world.account.statusDown = true;
    await show(<DeleteAccountScreen />);

    expect(screen.getByText("If you subscribed through the App Store")).toBeTruthy();
    expect(screen.queryByText("Billing stops right away")).toBeNull();
    expect(screen.getByLabelText("Manage subscription")).toBeTruthy();
    await pressDelete();
    expect(lastAlert()[1]).toBe("Your account, computers and personal data will be permanently removed after five days. If you subscribed through the App Store, Apple keeps billing until you cancel it there.");
  });

  it("tells an App Store subscriber on Android that Apple keeps billing until they cancel on an iPhone or iPad", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    ownsPlan("matrix_starter");
    await show(<DeleteAccountScreen />);

    const notice = within(screen.getByTestId("apple-subscription-notice"));
    expect(notice.getByText("Deleting your account doesn’t cancel it. Cancel it in Settings on your iPhone or iPad so Apple stops charging you.")).toBeTruthy();
    expect(screen.queryByText("Billing stops right away")).toBeNull();
    // Apple's subscription sheet is on iOS only.
    expect(screen.queryByLabelText("Manage subscription")).toBeNull();
    await pressDelete();
    expect(lastAlert()[1]).toBe("Your account, computers and personal data will be permanently removed after five days. Apple keeps billing your subscription until you cancel it in Settings on your iPhone or iPad.");
  });

  it("keeps the web plan's words on Android for a plan billed on the web", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    world.account.webPlan = "matrix_builder";
    await show(<DeleteAccountScreen />);
    await pressDelete();

    expect(screen.getByText("Billing stops right away")).toBeTruthy();
    expect(lastAlert()).toEqual(["Delete your account?", STRIPE]);
  });

  it("keeps the web plan's words for a plan billed on the web", async () => {
    world.account.webPlan = "matrix_builder";
    await show(<DeleteAccountScreen />);
    await pressDelete();

    expect(lastAlert()).toEqual(["Delete your account?", STRIPE]);
  });

  it("says when a plan with renewal off ends, instead of asking to cancel it", async () => {
    ownsPlan("matrix_starter");
    world.account.autoRenew = false;
    await show(<DeleteAccountScreen />);

    expect(screen.getByText("Your Starter plan ends on 15 January 2027")).toBeTruthy();
    expect(screen.queryByText(/Cancel it in the App Store/)).toBeNull();
    await pressDelete();
    expect(lastAlert()[1]).toBe("Your account, computers and personal data will be permanently removed after five days. Your Starter plan ends on 15 January 2027, and Apple won’t charge you again.");
  });

  it("still says Apple bills a plan in its grace period", async () => {
    ownsPlan("matrix_starter");
    world.account.planStatus = "past_due";
    world.account.graceEndsAt = "2026-12-24T10:00:00.000Z";
    await show(<DeleteAccountScreen />);

    expect(screen.getByText("Your Starter subscription is billed by Apple")).toBeTruthy();
    await pressDelete();
    expect(lastAlert()).toEqual(["Delete your account?", APPLE]);
  });

  it("makes no web-billing claim to an App Store owner whose deletion is scheduled", async () => {
    ownsPlan("matrix_starter");
    mockAccountDeletion.status = { status: "scheduled", erasesAfter: "2026-12-20T10:00:00.000Z", completesBy: "2026-12-21T10:00:00.000Z", billingStopped: true };
    await show(<DeleteAccountScreen />);

    expect(screen.queryByText(/Future billing has stopped|restart your subscription|Billing cancellation/)).toBeNull();
    expect(screen.getByText("You can cancel until deletion starts.")).toBeTruthy();
    expect(screen.getByText("Your Starter subscription is billed by Apple")).toBeTruthy();
    expect(screen.getByLabelText("Manage subscription")).toBeTruthy();
  });

  it("makes no web-billing claim to an App Store owner who cancelled deletion", async () => {
    ownsPlan("matrix_starter");
    mockAccountDeletion.status = { status: "cancelled", erasesAfter: null, completesBy: null, billingStopped: true };
    await show(<DeleteAccountScreen />);

    expect(screen.getByText("Your account is no longer scheduled for deletion.")).toBeTruthy();
    expect(screen.queryByText(/subscription was not restarted/)).toBeNull();
    expect(screen.getByText("Your Starter subscription is billed by Apple")).toBeTruthy();
  });
});
