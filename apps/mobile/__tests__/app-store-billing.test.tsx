// Native Mobile (iOS) Billing for App Store owners, spec 2796 J8–J12 and J14:
// the real Settings › Billing and Delete account screens, with StoreKit faked
// at expo-iap's native module and the platform faked at `fetch`.
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { Alert, Linking, Platform } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { matrixAppStorePlanProductId, type MatrixHostedBillingPlanSlug, type MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";

import { createPaywallWorld, type PaywallWorld } from "./app-store-paywall-world";

const mockReplace = jest.fn();
const mockRouter = { replace: (...args: unknown[]) => mockReplace(...args), push: jest.fn(), back: jest.fn() };
const mockNavigation = { name: "navigation container" };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useNavigationContainerRef: () => mockNavigation }));
// Where See plans lands is checked with Expo Router's own navigators in index-route-navigation.test.tsx.
const mockShowGate = jest.fn();
jest.mock("@/lib/root-navigation", () => ({ showGateFromRoot: (...args: unknown[]) => mockShowGate(...args) }));
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => (require("./app-store-test-world") as typeof import("./app-store-test-world")).sessionToken("user_a") }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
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
// The v1 screen's hook (the fallback); this suite covers what status v3 shows.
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
  status: { status: "none", erasesAfter: null, completesBy: null, billingStopped: false },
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

// The Settings tab's own rows; only its 7.3a banner reads billing status.
jest.mock("@/lib/notifications/sign-out", () => ({ signOutWithNotifications: jest.fn() }));
jest.mock("@/lib/analytics", () => ({ resetAnalytics: jest.fn() }));
jest.mock("@/lib/terminal-scrollback", () => ({ clearAllScrollback: jest.fn() }));
const mockForgetJourney = jest.fn(async (_userId: string) => undefined);
jest.mock("@/lib/journey-cache", () => ({ forgetJourneyConnectable: (userId: string) => mockForgetJourney(userId) }));

import SettingsTab from "../app/(drawer)/(tabs)/settings";
import BillingSettingsScreen from "../app/settings-detail/billing";
import DeleteAccountScreen from "../app/settings-detail/delete-account";

let world: PaywallWorld;
const clients: QueryClient[] = [];

beforeEach(() => {
  jest.clearAllMocks();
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

function SafeArea({ children }: { children: ReactNode }) {
  return <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 0, left: 0 }}>{children}</SafeAreaInsetsContext.Provider>;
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

describe("7.1 Billing for an App Store subscriber (J8)", () => {
  it("shows the plan at Apple's price, its computer, the renewal date and who bills it", async () => {
    ownsPlan("matrix_starter");
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Starter")).toBeTruthy();
    expect(screen.getByText("$19.99/month")).toBeTruthy();
    expect(screen.getByText("2 vCPU · 4 GB RAM · 80 GB disk")).toBeTruthy();
    expect(screen.getByText("Renews")).toBeTruthy();
    expect(screen.getByText("15 January 2027")).toBeTruthy();
    expect(screen.getByText("App Store")).toBeTruthy();
    // Every other plan needs a bigger computer than the one running.
    expect(screen.queryByLabelText("Change plan")).toBeNull();
    expect(screen.getByText("$18.40 left")).toBeTruthy();
    expect(screen.getByText("Credit doesn’t expire")).toBeTruthy();
    // Nothing points outside the App Store (guideline 3.1.1).
    expect(screen.queryByText(/browser|matrix-os\.com|portal/i)).toBeNull();
  });

  it("opens Apple's subscription sheet from Manage subscription, then reads the plan again", async () => {
    ownsPlan("matrix_starter");
    await show(<BillingSettingsScreen />);
    const checks = world.account.statusChecks;
    await press("Manage subscription");

    expect(world.storeKit.manageSheets).toBe(1);
    expect(world.account.statusChecks).toBeGreaterThan(checks);
  });

  it("opens Apple's subscriptions page when the sheet cannot open", async () => {
    ownsPlan("matrix_starter");
    world.storeKit.manageSheetError = new Error("StoreKit unavailable");
    const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await show(<BillingSettingsScreen />);
    await press("Manage subscription");

    expect(openUrl).toHaveBeenCalledWith("https://apps.apple.com/account/subscriptions");
  });

  it("says when a plan whose renewal was turned off ends", async () => {
    ownsPlan("matrix_starter");
    world.account.autoRenew = false;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Ends")).toBeTruthy();
    expect(screen.getByText("15 January 2027")).toBeTruthy();
    expect(screen.queryByText("Renews")).toBeNull();
  });

  it("says which plan the next renewal moves to, in place of Renews", async () => {
    ownsPlan("matrix_max");
    world.account.renewalPlan = "matrix_starter";
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Changes to Starter")).toBeTruthy();
    expect(screen.getByText("15 January 2027")).toBeTruthy();
    expect(screen.queryByText("Renews")).toBeNull();
    // Max still runs, at its own price, until then.
    expect(screen.getByText("Max")).toBeTruthy();
    expect(screen.getByText("$99.99/month")).toBeTruthy();
  });

  it("says the plan ends, not that it changes, once renewal is off", async () => {
    ownsPlan("matrix_max");
    world.account.renewalPlan = "matrix_starter";
    world.account.autoRenew = false;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Ends")).toBeTruthy();
    expect(screen.queryByText(/^Changes to/)).toBeNull();
  });

  it("still shows the plan on a platform that knows no scheduled change", async () => {
    ownsPlan("matrix_max");
    world.account.beforeStatusV3 = true;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Renews")).toBeTruthy();
    expect(screen.getByLabelText("Manage subscription")).toBeTruthy();
    expect(screen.getByText("Move to Starter or Builder")).toBeTruthy();
  });

  it("offers only plans sold where the computer runs", async () => {
    ownsPlan("matrix_starter", "region_ash");
    await show(<BillingSettingsScreen />);

    // Builder and Max are not sold in Ashburn.
    expect(screen.queryByLabelText("Change plan")).toBeNull();
    expect(screen.getByText("Starter")).toBeTruthy();
  });

  it("restores purchases and says so", async () => {
    ownsPlan("matrix_starter");
    world.platform.restoreAnswer = { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0 };
    await show(<BillingSettingsScreen />);
    await press("Restore purchases");

    expect(world.platform.restores).toHaveLength(1);
    expect(Alert.alert).toHaveBeenCalledWith("Purchases restored", "Your App Store purchases are on this account.");
  });

  it("falls back to the plan as the web knows it when status v3 cannot be read", async () => {
    ownsPlan("matrix_starter");
    world.account.statusDown = true;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Current plan")).toBeTruthy();
    expect(screen.queryByLabelText("Manage subscription")).toBeNull();
  });
});

describe("7.2 Change plan (J8)", () => {
  it("upgrades the subscription StoreKit holds, in the computer's region, and shows the new plan", async () => {
    const held = ownsPlan("matrix_starter");
    world.account.computerSize = MAX_COMPUTER;
    await show(<BillingSettingsScreen />);
    await press("Change plan");

    const sheet = within(screen.getByTestId("change-plan-sheet"));
    expect(options(sheet)).toEqual([
      ["Starter, current plan, $19.99/month, 2 vCPU · 4 GB RAM · 80 GB disk", false],
      ["Builder, $49.99/month, 8 vCPU · 16 GB RAM · 320 GB disk", true],
      ["Max, $99.99/month, 12 vCPU · 24 GB RAM · 480 GB disk", false],
    ]);
    expect(sheet.getByText("Upgrades take effect now. Apple refunds the unused part of Starter.")).toBeTruthy();
    expect(sheet.getByText(
      "Builder, 1 month at $49.99. Renews automatically each month until you cancel in Settings at least 24 hours before renewal.",
    )).toBeTruthy();
    await press("Upgrade for $49.99/month");

    expect(world.platform.intents).toEqual([{
      kind: "plan",
      planSlug: "matrix_builder",
      regionSlug: "region_fsn1",
      originalTransactionId: held.originalTransactionIdentifierIOS,
      intentId: world.platform.intentId(1),
    }]);
    expect(screen.queryByTestId("change-plan-sheet")).toBeNull();
    expect(screen.getByText("Builder")).toBeTruthy();
    expect(Alert.alert).toHaveBeenCalledWith("Plan changed", "You’re on Builder now.");
  });

  it("schedules a smaller plan for the next renewal and says when it starts", async () => {
    const held = ownsPlan("matrix_max");
    // Apple answers a downgrade with the current subscription: it switches at the next renewal.
    world.storeKit.respond = () => world.storeKit.entitlements.get(held.transactionId);
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    const sheet = within(screen.getByTestId("change-plan-sheet"));
    fireEvent.press(sheet.getByLabelText(/^Starter/));

    expect(sheet.getByText("Smaller plans start at your next renewal, on 15 January 2027. You keep Max until then.")).toBeTruthy();
    await press("Switch on 15 January 2027");

    expect(Alert.alert).toHaveBeenCalledWith("Plan change scheduled", "You move to Starter on 15 January 2027.");
    expect(screen.queryByTestId("change-plan-sheet")).toBeNull();
    expect(screen.getByText("Max")).toBeTruthy();
  });

  it("marks the scheduled plan, which can't be bought again, and opens on one that can", async () => {
    ownsPlan("matrix_max");
    world.account.renewalPlan = "matrix_starter";
    await show(<BillingSettingsScreen />);
    expect(screen.getByText("Move to Builder")).toBeTruthy();
    await press("Change plan");
    const sheet = within(screen.getByTestId("change-plan-sheet"));

    expect(options(sheet)).toEqual([
      ["Starter, scheduled plan, $19.99/month, 2 vCPU · 4 GB RAM · 80 GB disk", false],
      ["Builder, $49.99/month, 8 vCPU · 16 GB RAM · 320 GB disk", true],
      ["Max, current plan, $99.99/month, 12 vCPU · 24 GB RAM · 480 GB disk", false],
    ]);
    expect(sheet.getByText("Scheduled")).toBeTruthy();
    // One change waits at a time: picking Builder gives up the move to Starter.
    expect(sheet.getByText(
      "Smaller plans start at your next renewal, on 15 January 2027. You keep Max until then. This replaces your move to Starter.",
    )).toBeTruthy();
    expect(sheet.getByLabelText("Switch on 15 January 2027").props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));

    fireEvent.press(sheet.getByLabelText(/^Starter/));
    expect(sheet.getByText("You move to Starter on 15 January 2027. You keep Max until then.")).toBeTruthy();
    expect(sheet.getByLabelText("Already scheduled").props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(sheet.queryByText(/Renews automatically/)).toBeNull();
    await press("Already scheduled");
    expect(world.platform.intents).toEqual([]);
  });

  it("says an upgrade gives up the scheduled plan, and where to keep the current one", async () => {
    ownsPlan("matrix_builder");
    world.account.computerSize = MAX_COMPUTER;
    world.account.renewalPlan = "matrix_starter";
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    const sheet = within(screen.getByTestId("change-plan-sheet"));

    expect(sheet.getByText(
      "Upgrades take effect now. Apple refunds the unused part of Builder. This replaces your move to Starter.",
    )).toBeTruthy();
    fireEvent.press(sheet.getByLabelText(/^Builder/));
    expect(sheet.getByText("You move to Starter on 15 January 2027. To stay on Builder, use Manage subscription.")).toBeTruthy();
  });

  it("offers no change when the scheduled plan is the only other one", async () => {
    ownsPlan("matrix_builder");
    world.account.renewalPlan = "matrix_starter";
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Changes to Starter")).toBeTruthy();
    expect(screen.queryByLabelText("Change plan")).toBeNull();
  });

  it("cannot buy the plan the owner already has", async () => {
    ownsPlan("matrix_builder");
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    const sheet = within(screen.getByTestId("change-plan-sheet"));
    fireEvent.press(sheet.getByLabelText(/^Builder/));

    expect(sheet.getByLabelText("Current plan").props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  });

  it("keeps the sheet open when Apple's sheet is cancelled", async () => {
    ownsPlan("matrix_starter");
    world.account.computerSize = MAX_COMPUTER;
    world.storeKit.next = "cancel";
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    await press("Upgrade for $49.99/month");

    expect(screen.getByTestId("change-plan-sheet")).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("keeps the sheet open to try again when StoreKit proves nothing was charged", async () => {
    ownsPlan("matrix_starter");
    world.account.computerSize = MAX_COMPUTER;
    world.storeKit.next = "fail";
    world.storeKit.failCode = "item-unavailable";
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    await press("Upgrade for $49.99/month");

    expect(Alert.alert).toHaveBeenCalledWith("Purchase didn’t go through", expect.stringContaining("haven’t been charged"));
    expect(screen.getByTestId("change-plan-sheet")).toBeTruthy();
  });

  it("says a plan change couldn't be confirmed when StoreKit's error can't tell, and closes the sheet", async () => {
    ownsPlan("matrix_starter");
    world.account.computerSize = MAX_COMPUTER;
    world.storeKit.next = "fail";
    world.storeKit.failCode = "network-error";
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    await press("Upgrade for $49.99/month");

    expect(Alert.alert).toHaveBeenCalledWith(
      "We couldn’t confirm your purchase",
      "If Apple charged you, your plan will start on its own. If not, you can try again.",
    );
    expect(screen.queryByTestId("change-plan-sheet")).toBeNull();
  });

  it("sends the owner to support when Apple charged and the server refused", async () => {
    ownsPlan("matrix_starter");
    world.account.computerSize = MAX_COMPUTER;
    world.platform.defaultAnswer = () => ({ refuse: "invalid_purchase" });
    const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    await press("Upgrade for $49.99/month");

    expect(Alert.alert).toHaveBeenCalledWith(
      "We couldn’t finish your purchase",
      "Apple took the payment, but we couldn’t apply it to this account. Contact support and we’ll sort it out.",
      expect.any(Array),
    );
    const buttons = (Alert.alert as jest.Mock).mock.calls.at(-1)![2] as Array<{ text: string; onPress?: () => void }>;
    buttons.find((button) => button.text === "Contact support")!.onPress!();
    expect(openUrl).toHaveBeenCalledWith("mailto:support@matrix-os.com");
  });
});

describe("7.5 and 7.6 Buy Matrix AI credit (J10)", () => {
  it("buys a pack at Apple's price and shows the new balance", async () => {
    ownsPlan("matrix_starter");
    mockCredit.refetch.mockImplementation(async () => { mockCredit.balanceMicrousd = 28_400_000; });
    await show(<BillingSettingsScreen />);
    await press("Buy credit");

    const sheet = within(screen.getByTestId("buy-credit-sheet"));
    expect(sheet.getByText("$18.40")).toBeTruthy();
    expect(options(sheet)).toEqual([
      ["$5 of Matrix AI credit, $5.00", false],
      ["$10 of Matrix AI credit, $10.00", true],
      ["$25 of Matrix AI credit, $25.00", false],
    ]);
    expect(sheet.getByText("Credit doesn’t expire. One-time purchase, no subscription.")).toBeTruthy();
    await press("Buy for $10.00");

    expect(world.platform.intents).toEqual([{ kind: "credit", pack: "usd_10" }]);
    expect(screen.getByRole("header", { name: "Credit added" })).toBeTruthy();
    expect(screen.getByText("$10 of Matrix AI credit is ready to use. Your balance is now $28.40.")).toBeTruthy();
    await press("Done");
    expect(screen.queryByTestId("buy-credit-sheet")).toBeNull();
  });

  it("shows no credit section while credit is not for sale, and still offers plan changes", async () => {
    ownsPlan("matrix_starter");
    world.account.computerSize = MAX_COMPUTER;
    world.account.creditForSale = false;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Starter")).toBeTruthy();
    expect(screen.getByLabelText("Change plan")).toBeTruthy();
    expect(screen.queryByText("Matrix AI credit")).toBeNull();
    expect(screen.queryByText("$18.40 left")).toBeNull();
    expect(screen.queryByLabelText("Buy credit")).toBeNull();
    expect(screen.queryByTestId("buy-credit-sheet")).toBeNull();
  });

  it("says a credit purchase couldn't be confirmed when StoreKit's error can't tell", async () => {
    ownsPlan("matrix_starter");
    world.storeKit.next = "fail";
    world.storeKit.failCode = "network-error";
    await show(<BillingSettingsScreen />);
    await press("Buy credit");
    await press("Buy for $10.00");

    expect(Alert.alert).toHaveBeenCalledWith(
      "We couldn’t confirm your purchase",
      "If Apple charged you, your credit will be added on its own. If not, you can try again.",
    );
    expect(screen.queryByTestId("buy-credit-sheet")).toBeNull();
  });

  it("does not call an old balance new when the ledger has not caught up", async () => {
    ownsPlan("matrix_starter");
    await show(<BillingSettingsScreen />);
    await press("Buy credit");
    await press("Buy for $10.00");

    expect(screen.getByText("$10 of Matrix AI credit is ready to use.")).toBeTruthy();
  });

  it("keeps the buy button busy while Apple's sheet is open", async () => {
    ownsPlan("matrix_starter");
    // Apple's sheet stays open until the owner answers it.
    let answer = () => {};
    world.storeKit.respond = (sku, token) => new Promise((resolve) => {
      answer = () => resolve(world.storeKit.charge(sku, token));
    });
    await show(<BillingSettingsScreen />);
    await press("Buy credit");
    await press("Buy for $10.00");

    expect(screen.getByLabelText("Buy for $10.00").props.accessibilityState).toEqual(expect.objectContaining({ busy: true, disabled: true }));
    expect(screen.getByLabelText("$5 of Matrix AI credit, $5.00").props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    answer();
    await settle();
    expect(screen.getByRole("header", { name: "Credit added" })).toBeTruthy();
    expect(world.platform.intents).toHaveLength(1);
  });
});

describe("7.3 renewal problems (J9)", () => {
  it("asks for a new payment method during Apple's grace period (7.3a)", async () => {
    ownsPlan("matrix_starter");
    world.account.planStatus = "past_due";
    world.account.graceEndsAt = "2026-12-24T10:00:00.000Z";
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Apple couldn’t renew your plan")).toBeTruthy();
    expect(screen.getByText(
      "Update your payment method in the App Store by 24 December 2026 to keep Starter. Your computer keeps running until then.",
    )).toBeTruthy();
    expect(screen.getByText("Payment due")).toBeTruthy();
    expect(screen.queryByLabelText("Change plan")).toBeNull();
    expect(screen.queryByLabelText("Buy credit")).toBeNull();
    await press("Update payment method");
    expect(world.storeKit.manageSheets).toBe(1);
  });

  it("shows 7.3a's banner at the top of Settings too, and nothing there while the plan is paid", async () => {
    ownsPlan("matrix_starter");
    await show(<SafeArea><SettingsTab /></SafeArea>);
    expect(screen.queryByText("Apple couldn’t renew your plan")).toBeNull();
    expect(screen.getByText("Billing")).toBeTruthy();
  });

  it("asks for a new payment method on Settings during Apple's grace period (7.3a)", async () => {
    ownsPlan("matrix_starter");
    world.account.planStatus = "past_due";
    world.account.graceEndsAt = "2026-12-24T10:00:00.000Z";
    await show(<SafeArea><SettingsTab /></SafeArea>);

    expect(screen.getByText("Apple couldn’t renew your plan")).toBeTruthy();
    expect(screen.getByText(
      "Update your payment method in the App Store by 24 December 2026 to keep Starter. Your computer keeps running until then.",
    )).toBeTruthy();
    await press("Update payment method");
    expect(world.storeKit.manageSheets).toBe(1);
  });

  it("shows a plan that ended when Apple couldn't take the payment, and opens 6.1 from See plans (7.3b)", async () => {
    ownsPlan("matrix_starter");
    world.account.planStatus = "canceled";
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Your Starter plan has ended")).toBeTruthy();
    expect(screen.getByText(
      "Apple couldn’t take the payment, so the subscription stopped. Your computer is paused until you subscribe again.",
    )).toBeTruthy();
    expect(screen.getByText("10 December 2026")).toBeTruthy();
    expect(screen.queryByLabelText("Change plan")).toBeNull();
    await press("See plans");
    // The shell is no answer for an ended plan: the gate opens 6.1 instead of
    // a remembered shell entry sending the owner back.
    expect(mockForgetJourney).toHaveBeenCalledWith("user_a");
    expect(mockShowGate).toHaveBeenCalledWith(mockNavigation, { plans: "open" });
  });

  it("does not blame the payment for a plan whose renewal was turned off (7.3b)", async () => {
    ownsPlan("matrix_starter");
    world.account.planStatus = "canceled";
    world.account.autoRenew = false;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("The subscription ended. Your computer is paused until you subscribe again.")).toBeTruthy();
    expect(screen.queryByText(/couldn’t take the payment/)).toBeNull();
  });
});

describe("other owners on iOS", () => {
  it("offers a free owner Restore purchases and nothing to buy (7.4, J11)", async () => {
    world.account.free = "eligible";
    world.account.computer = true;
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Free")).toBeTruthy();
    expect(screen.getByText("$0")).toBeTruthy();
    expect(screen.queryByLabelText("See plans")).toBeNull();
    expect(screen.queryByLabelText("Buy credit")).toBeNull();
    await press("Restore purchases");
    expect(Alert.alert).toHaveBeenCalledWith("Nothing to restore", "This Apple Account has no Matrix subscription to restore.");
  });

  it("shows a plan billed on the web read-only, with no price or link (6.8, J12)", async () => {
    world.account.free = "none";
    world.account.webPlan = "matrix_builder";
    const openUrl = jest.spyOn(Linking, "openURL");
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Builder")).toBeTruthy();
    expect(screen.getByText("Outside the App Store")).toBeTruthy();
    expect(screen.getByText("This plan is billed on the web, so it can’t be changed in this app.")).toBeTruthy();
    expect(screen.queryByText(/\$/)).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("leaves Android's Billing as it was, asking nothing of status v3", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    ownsPlan("matrix_starter");
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Current plan")).toBeTruthy();
    expect(world.account.statusChecks).toBe(0);
  });
});

describe("7.7 deleting an account with an App Store subscription (J14)", () => {
  it("says Apple keeps billing, offers Apple's sheet, and still allows deletion", async () => {
    ownsPlan("matrix_starter");
    await show(<DeleteAccountScreen />);

    expect(screen.getByText("Your Starter subscription is billed by Apple")).toBeTruthy();
    expect(screen.getByText("Deleting your account doesn’t cancel it. Cancel it in the App Store so Apple stops charging you.")).toBeTruthy();
    expect(screen.queryByText("Billing stops right away")).toBeNull();
    expect(screen.getByLabelText("Delete account")).toBeTruthy();
    await press("Manage subscription");
    expect(world.storeKit.manageSheets).toBe(1);
  });

  it("says nothing of Apple once Apple stopped billing the plan", async () => {
    ownsPlan("matrix_starter");
    world.account.planStatus = "canceled";
    await show(<DeleteAccountScreen />);

    expect(screen.queryByText(/billed by Apple/)).toBeNull();
  });

  it("says nothing of Apple when the plan is billed elsewhere", async () => {
    world.account.webPlan = "matrix_builder";
    await show(<DeleteAccountScreen />);

    expect(screen.queryByText(/billed by Apple/)).toBeNull();
    expect(screen.getByText("Billing stops right away")).toBeTruthy();
  });

  it("says Apple bills the plan on Android too, which may have been bought on an iPhone", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    ownsPlan("matrix_starter");
    await show(<DeleteAccountScreen />);

    expect(screen.getByText(/billed by Apple/)).toBeTruthy();
    expect(world.account.statusChecks).toBe(1);
  });
});
