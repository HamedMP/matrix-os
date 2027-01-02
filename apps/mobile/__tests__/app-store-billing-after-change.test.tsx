// What Settings shows after the owner changed something with Apple (spec 2796
// J8, J14, ENG-830): the platform hears of it from Apple's notification, tens
// of seconds later, so the screens read the plan again for a while. Real
// screens and the app's own cache times, on a fake clock.
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { Alert, AppState, Linking, type AppStateStatus } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { matrixAppStorePlanProductId, type MatrixHostedBillingPlanSlug } from "@matrix-os/contracts";

import { createPaywallWorld, type PaywallWorld } from "./app-store-paywall-world";

jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  useNavigationContainerRef: () => ({}),
}));
jest.mock("@/lib/root-navigation", () => ({ showGateFromRoot: jest.fn() }));
/** The signed-in account, as the screens know it. */
let mockOwner = "user_a";
/** The account the session token names, when Clerk has switched and the screens have not heard yet. */
let mockTokenUser: string | null = null;
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: mockOwner,
    getToken: async () => (require("./app-store-test-world") as typeof import("./app-store-test-world")).sessionToken(mockTokenUser ?? mockOwner),
  }),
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
jest.mock("@/lib/queries/use-matrix-credit-balance", () => ({
  useMatrixCreditBalance: () => ({ balanceMicrousd: null, label: null, isPending: false, isError: false, refetch: jest.fn() }),
}));
jest.mock("@/lib/queries/use-settings-billing", () => ({
  useSettingsBilling: () => ({ billing: null, isPending: false, isError: false, openPortal: jest.fn(), isOpeningPortal: false }),
}));
const mockDeletion = {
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
  useAccountDeletion: () => mockDeletion,
  useAccountExport: () => ({
    files: null, instructions: [], hasMoreFiles: false, loadFiles: jest.fn(), loadMoreFiles: jest.fn(),
    isLoadingFiles: false, fetchRecords: jest.fn(), isFetchingRecords: false,
  }),
}));
jest.mock("@/lib/notifications/sign-out", () => ({ signOutWithNotifications: jest.fn() }));
jest.mock("@/lib/analytics", () => ({ resetAnalytics: jest.fn() }));
jest.mock("@/lib/terminal-scrollback", () => ({ clearAllScrollback: jest.fn() }));
jest.mock("@/lib/journey-cache", () => ({ forgetJourneyConnectable: jest.fn() }));

import SettingsTab from "../app/(drawer)/(tabs)/settings";
import BillingSettingsScreen from "../app/settings-detail/billing";
import DeleteAccountScreen from "../app/settings-detail/delete-account";
import { mobileQueryClient } from "../lib/query-client";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let world: PaywallWorld;
let client: QueryClient;
let appStateListeners: Array<(state: AppStateStatus) => void>;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-15T10:00:00.000Z") });
  mockOwner = "user_a";
  mockTokenUser = null;
  world = createPaywallWorld();
  // The cache times the app runs with: a page opened again within 30 s would not read again by itself.
  client = new QueryClient({ defaultOptions: mobileQueryClient.getDefaultOptions() });
  appStateListeners = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.push(listener as (state: AppStateStatus) => void);
    return { remove: () => { appStateListeners = appStateListeners.filter((kept) => kept !== listener); } } as never;
  });
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
});
afterEach(() => {
  client.clear();
  world.dispose();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function ownsPlan(planSlug: MatrixHostedBillingPlanSlug) {
  const purchase = world.storeKit.charge(matrixAppStorePlanProductId(planSlug)!, world.ownerToken);
  world.storeKit.unfinished.delete(purchase.transactionId);
  world.account.plan = { planSlug, regionSlug: "region_fsn1" };
  world.account.computer = true;
  return purchase;
}

/** Time passes with nobody touching the phone. */
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

/** What Apple's notification changes at the platform, this long from now. */
function platformHears(ms: number, change: () => void) {
  setTimeout(change, ms);
}

async function show(element: ReactNode) {
  const view = render(
    <QueryClientProvider client={client}>
      <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 0, left: 0 }}>{element}</SafeAreaInsetsContext.Provider>
    </QueryClientProvider>,
  );
  await pass(50);
  return view;
}

async function press(label: string) {
  const matches = screen.getAllByLabelText(label);
  expect(matches).toHaveLength(1);
  fireEvent.press(matches[0]!);
  await pass(50);
}

const appTurns = (state: AppStateStatus) => act(async () => {
  for (const listener of [...appStateListeners]) listener(state);
  await jest.advanceTimersByTimeAsync(50);
});

describe("after Apple's subscription sheet closes", () => {
  it("shows that the plan ends once the platform hears of the cancel, with the page left open", async () => {
    ownsPlan("matrix_starter");
    await show(<BillingSettingsScreen />);
    await press("Manage subscription");
    platformHears(40 * SECOND, () => { world.account.autoRenew = false; });
    await pass(30 * SECOND);
    expect(screen.getByText("Renews")).toBeTruthy();

    await pass(30 * SECOND);
    expect(screen.getByText("Ends")).toBeTruthy();
    expect(screen.queryByText("Renews")).toBeNull();
  });

  it("shows a plan changed in that sheet the same way", async () => {
    ownsPlan("matrix_max");
    await show(<BillingSettingsScreen />);
    await press("Manage subscription");
    platformHears(15 * SECOND, () => { world.account.renewalPlan = "matrix_starter"; });
    await pass(25 * SECOND);

    expect(screen.getByText("Changes to Starter")).toBeTruthy();
  });

  it("follows every answer Apple sends, not only the first", async () => {
    ownsPlan("matrix_max");
    await show(<BillingSettingsScreen />);
    await press("Manage subscription");
    platformHears(4 * SECOND, () => { world.account.renewalPlan = "matrix_starter"; });
    platformHears(40 * SECOND, () => { world.account.autoRenew = false; });
    await pass(6 * SECOND);
    expect(screen.getByText("Changes to Starter")).toBeTruthy();

    await pass(MINUTE);
    expect(screen.getByText("Ends")).toBeTruthy();
  });

  it("stops asking after two minutes", async () => {
    ownsPlan("matrix_starter");
    await show(<BillingSettingsScreen />);
    const before = world.account.statusChecks;
    await press("Manage subscription");
    await pass(3 * MINUTE);
    const checks = world.account.statusChecks - before;
    expect(checks).toBeGreaterThan(1);
    expect(checks).toBeLessThanOrEqual(9);

    await pass(60 * MINUTE);
    expect(world.account.statusChecks - before).toBe(checks);
  });

  it("keeps catching up when the page is left and opened again", async () => {
    ownsPlan("matrix_starter");
    const page = await show(<BillingSettingsScreen />);
    await press("Manage subscription");
    platformHears(40 * SECOND, () => { world.account.autoRenew = false; });
    page.unmount();
    const left = world.account.statusChecks;
    await pass(20 * SECOND);
    // Nobody is looking: nothing is asked.
    expect(world.account.statusChecks).toBe(left);

    await show(<BillingSettingsScreen />);
    expect(screen.getByText("Renews")).toBeTruthy();
    await pass(40 * SECOND);
    expect(screen.getByText("Ends")).toBeTruthy();
  });

  it("asks once per moment though Settings is still open under Billing", async () => {
    world.account.graceEndsAt = null;
    ownsPlan("matrix_starter");
    await show(<><SettingsTab /><BillingSettingsScreen /></>);
    const before = world.account.statusChecks;
    await press("Manage subscription");
    await pass(3 * MINUTE);

    expect(world.account.statusChecks - before).toBeLessThanOrEqual(9);
  });

  it("does not ask for another account that signs in meanwhile", async () => {
    ownsPlan("matrix_starter");
    const page = await show(<BillingSettingsScreen />);
    await press("Manage subscription");
    page.unmount();
    mockOwner = "user_b";
    await show(<BillingSettingsScreen />);
    const before = world.account.statusChecks;
    await pass(3 * MINUTE);

    expect(world.account.statusChecks).toBe(before);
  });

  it("drops the payment warning on Settings once Apple took the payment (7.3a)", async () => {
    ownsPlan("matrix_starter");
    world.account.planStatus = "past_due";
    world.account.graceEndsAt = "2026-12-24T10:00:00.000Z";
    await show(<SettingsTab />);
    await press("Update payment method");
    platformHears(30 * SECOND, () => { world.account.planStatus = "active"; });
    await pass(MINUTE);

    expect(screen.queryByText("Apple couldn’t renew your plan")).toBeNull();
  });

  it("tells Delete account that the plan ends, once cancelled there (7.7)", async () => {
    ownsPlan("matrix_starter");
    await show(<DeleteAccountScreen />);
    await press("Manage subscription");
    platformHears(40 * SECOND, () => { world.account.autoRenew = false; });
    await pass(MINUTE);

    expect(screen.getByText("Your Starter plan ends on 15 January 2027")).toBeTruthy();
  });

  it("waits for the owner to come back when Apple's page opened outside the app", async () => {
    ownsPlan("matrix_starter");
    world.storeKit.manageSheetError = new Error("StoreKit unavailable");
    jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await show(<BillingSettingsScreen />);
    await press("Manage subscription");
    await appTurns("background");
    // Longer away than the app keeps checking.
    await pass(5 * MINUTE);
    platformHears(40 * SECOND, () => { world.account.autoRenew = false; });
    await appTurns("active");
    expect(screen.getByText("Renews")).toBeTruthy();

    await pass(MINUTE);
    expect(screen.getByText("Ends")).toBeTruthy();
  });
});

describe("after a plan change in the app (7.2)", () => {
  it("shows the scheduled plan once the platform hears of it", async () => {
    const held = ownsPlan("matrix_max");
    // Apple answers a downgrade with the current subscription: it switches at the next renewal.
    world.storeKit.respond = () => world.storeKit.entitlements.get(held.transactionId);
    await show(<BillingSettingsScreen />);
    await press("Change plan");
    fireEvent.press(within(screen.getByTestId("change-plan-sheet")).getByLabelText(/^Starter/));
    await pass(50);
    await press("Switch on 15 January 2027");
    await pass(SECOND);
    expect(Alert.alert).toHaveBeenCalledWith("Plan change scheduled", "You move to Starter on 15 January 2027.");
    platformHears(8 * SECOND, () => { world.account.renewalPlan = "matrix_starter"; });
    await pass(15 * SECOND);

    expect(screen.getByText("Changes to Starter")).toBeTruthy();
  });
});

describe("when nothing was changed here", () => {
  it("reads the plan again when the page opens, however fresh the last answer is", async () => {
    ownsPlan("matrix_starter");
    const page = await show(<BillingSettingsScreen />);
    page.unmount();
    world.account.autoRenew = false;
    await pass(5 * SECOND);
    await show(<BillingSettingsScreen />);

    expect(screen.getByText("Ends")).toBeTruthy();
  });

  it("reads it again when the app comes back to the foreground, once for all open pages", async () => {
    ownsPlan("matrix_starter");
    await show(<><SettingsTab /><BillingSettingsScreen /></>);
    world.account.autoRenew = false;
    const before = world.account.statusChecks;
    await appTurns("background");
    expect(world.account.statusChecks).toBe(before);
    await appTurns("active");

    expect(world.account.statusChecks - before).toBe(1);
    expect(screen.getByText("Ends")).toBeTruthy();
  });

  it("never polls a page that is only open", async () => {
    ownsPlan("matrix_starter");
    await show(<BillingSettingsScreen />);
    await pass(30 * MINUTE);

    expect(world.account.statusChecks).toBe(1);
  });
});

describe("when another account signs in", () => {
  /** user_a owns Starter; user_b, on the same phone, owns Max. */
  function twoOwners() {
    ownsPlan("matrix_starter");
    const other = world.addAccount("user_b");
    other.plan = { planSlug: "matrix_max", regionSlug: "region_fsn1" };
    other.computer = true;
    return other;
  }

  const shownPlan = () => within(screen.getByTestId("billing-plan-card"));

  it("never keeps its plan for the first account, whose read an older platform made ask twice", async () => {
    twoOwners();
    (await show(<BillingSettingsScreen />)).unmount();
    world.account.beforeStatusV3 = true;
    let answer = () => {};
    world.account.statusHeld = new Promise<void>((resolve) => { answer = resolve; });
    (await show(<BillingSettingsScreen />)).unmount();
    mockOwner = "user_b";
    await act(async () => { answer(); });
    await pass(10 * SECOND);

    // Back on the first account, while billing can't be read: the page shows what it last knew.
    mockOwner = "user_a";
    world.account.statusDown = true;
    await show(<BillingSettingsScreen />);
    await pass(10 * SECOND);

    expect(shownPlan().getByText("Starter")).toBeTruthy();
    expect(shownPlan().queryByText("Max")).toBeNull();
  });

  it("never shows its plan on a page still open for the first account", async () => {
    const other = twoOwners();
    await show(<BillingSettingsScreen />);
    mockTokenUser = "user_b";
    await appTurns("active");
    await pass(10 * SECOND);

    expect(other.statusChecks).toBe(0);
    expect(shownPlan().getByText("Starter")).toBeTruthy();
    expect(shownPlan().queryByText("Max")).toBeNull();
  });
});
