// Drives the real startup gate (`app/index.tsx`) through Expo Router's own
// navigators, over a stand-in of the shell's route tree. The chat screen also
// answers at `/`, so only real routing shows where the gate's redirects land.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Text } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { router, Slot, Stack, useNavigationContainerRef } from "expo-router";
import { Tabs } from "expo-router/tabs";
import { renderRouter, type RenderRouterResult } from "expo-router/testing-library";

const mockFetchMobileJourney = jest.fn();
const mockSelectedGateway = jest.fn();

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isSignedIn: true, userId: "user_a", getToken: async () => "session-token", signOut: jest.fn() }),
  getClerkInstance: () => ({ user: { id: "user_a" } }),
}));
// Only the stored computer choice is set by each test.
jest.mock("@/lib/storage", () => ({
  ...jest.requireActual("@/lib/storage"),
  getSelectedGatewayConnection: () => mockSelectedGateway(),
}));
jest.mock("@/lib/journey", () => ({
  ...jest.requireActual("@/lib/journey"),
  fetchMobileJourney: (...args: unknown[]) => mockFetchMobileJourney(...args),
}));
jest.mock("@/components/auth/SignInScreen", () => ({ SignInScreen: () => null }));
// Expo Router's test helpers swap the app's Reanimated stand-in for one the
// gate's screens cannot load. Which phase the gate is handed is what matters
// here; how it draws each phase is covered in index-route.test.tsx.
jest.mock("@/components/purchase/JourneyWithPlans", () => {
  const { Text, View } = jest.requireActual("react-native");
  return {
    JourneyWithPlans: ({ result, openPlansOnArrival }: {
      result: { status: string; journey?: { phase: string } } | null;
      openPlansOnArrival?: boolean;
    }) => (
      <View>
        <Text testID="journey-gate">{result === null ? "loading" : result.journey?.phase ?? result.status}</Text>
        {openPlansOnArrival ? <Text testID="plans-on-arrival">plans</Text> : null}
      </View>
    ),
  };
});

import Index from "../app/index";
import { showPlansFromBilling } from "../lib/app-store/see-plans";
import { rememberJourneyConnectable, wasJourneyConnectable } from "../lib/journey-cache";
import { HOSTED_GATEWAY, HOSTED_GATEWAY_URL } from "../lib/storage";

const Empty = () => null;
// Billing's See plans (7.3b) as the screen calls it; the screen itself is covered in app-store-billing.test.tsx.
function Billing() {
  const navigation = useNavigationContainerRef();
  return <Text onPress={() => void showPlansFromBilling(navigation, "user_a")}>See plans</Text>;
}
const ROUTES = {
  _layout: () => <Stack />,
  index: Index,
  "(drawer)/_layout": () => <Slot />,
  "(drawer)/(tabs)/_layout": () => (
    <Tabs>
      <Tabs.Screen name="(chats)" />
      <Tabs.Screen name="settings" />
    </Tabs>
  ),
  "(drawer)/(tabs)/(chats)/_layout": () => <Stack />,
  // The chat screen: like the gate, its URL is `/`.
  "(drawer)/(tabs)/(chats)/index": Empty,
  "(drawer)/(tabs)/settings": Empty,
  "settings-detail/billing": Billing,
};

const CHAT_SCREEN = ["(drawer)", "(tabs)", "(chats)"];
// What the platform answered in the report: the plan is bought, the region is not picked yet.
const CHOOSE_REGION = {
  status: "ok",
  journey: { phase: "install_choices_required", detail: "Choose where your Matrix computer runs.", nextAction: { kind: "choose_region" } },
};
const PLAN_ENDED = { status: "ok", journey: { phase: "plan_required", detail: "detail", nextAction: { kind: "choose_plan" } } };

interface State { routes: { name: string; state?: State }[] }

let app: RenderRouterResult;

/** The screens in the app's own root stack, bottom first. */
function rootStackRoutes(): string[] {
  const container = app.getRouterState() as State | undefined;
  const root = container?.routes.find((route) => route.name === "__root")?.state;
  return root?.routes.map((route) => route.name) ?? [];
}

/** The next journey request stays in flight until the test answers it. */
function pendingJourney() {
  let settle!: (value: unknown) => void;
  mockFetchMobileJourney.mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
  return (value: unknown) => act(async () => { settle(value); });
}

// `renderRouter` runs on Jest's fake timers: this lets the gate's awaits settle.
const flush = () => act(async () => { await jest.runOnlyPendingTimersAsync(); });

/** Launches on a remembered "ready" answer: the shell opens before the journey answers. */
async function launchFromMemory() {
  await rememberJourneyConnectable("user_a");
  const settle = pendingJourney();
  app = await renderRouter(ROUTES, { initialUrl: "/" });
  await flush();
  expect(app.getSegments()).toEqual(CHAT_SCREEN);
  return settle;
}

const realFetch = global.fetch;

beforeEach(async () => {
  jest.clearAllMocks();
  mockSelectedGateway.mockResolvedValue(HOSTED_GATEWAY);
  await AsyncStorage.clear();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

it("leaves the computer for the region step once the live journey says the computer is not ready", async () => {
  const settle = await launchFromMemory();
  // The gate shown next asks again and gets the same answer.
  mockFetchMobileJourney.mockResolvedValue(CHOOSE_REGION);

  await settle(CHOOSE_REGION);
  await flush();

  expect(app.getSegments()).toEqual([]);
  expect(rootStackRoutes()).toEqual(["index"]);
  expect(screen.getByTestId("journey-gate").props.children).toBe("install_choices_required");
  expect(await wasJourneyConnectable("user_a")).toBe(false);
});

it("leaves the computer when the plan has ended, whichever tab is open", async () => {
  const settle = await launchFromMemory();
  await act(async () => { router.navigate("/settings" as never); });
  mockFetchMobileJourney.mockResolvedValue(PLAN_ENDED);

  await settle(PLAN_ENDED);
  await flush();

  expect(app.getSegments()).toEqual([]);
  expect(screen.getByTestId("journey-gate").props.children).toBe("plan_required");
});

it("leaves nothing of the shell under the gate when a page was open above it", async () => {
  const settle = await launchFromMemory();
  await act(async () => { router.push("/settings-detail/billing" as never); });
  mockFetchMobileJourney.mockResolvedValue(PLAN_ENDED);

  await settle(PLAN_ENDED);
  await flush();

  // Going back from the gate cannot reach the computer.
  expect(rootStackRoutes()).toEqual(["index"]);
  expect(app.getSegments()).toEqual([]);
});

// The platform's answer about the selected computer, as journey-routes.test.ts
// gets it from the real route for a running connected server with no plan.
const READY = { phase: "ready", detail: "Your Matrix computer is ready.", nextAction: { kind: "open_shell", url: "https://app.matrix-os.com/" } };

it.each([
  // Has its own plan and runs.
  ["a second computer", "lab-2"],
  // Runs on the owner's machine and needs no plan.
  ["a connected server", "owned-0a1b2c3d"],
])("asks about %s by its slot and stays on it after a relaunch while the main computer is down", async (_name, slot) => {
  mockSelectedGateway.mockResolvedValue({
    ...HOSTED_GATEWAY,
    id: `matrix-os-hosted:${slot}:alice`,
    url: `${HOSTED_GATEWAY_URL}/vm/alice?runtime=${slot}`,
    runtimeSlot: slot,
  });
  const requested: string[] = [];
  global.fetch = jest.fn(async (input: string) => {
    requested.push(input);
    // The main computer is suspended and still being rebuilt.
    const aboutSelected = new URL(input).searchParams.get("runtimeSlot") === slot;
    const journey = aboutSelected ? READY : { phase: "provisioning", detail: "detail", nextAction: { kind: "wait" } };
    return new Response(JSON.stringify(journey), { status: 200 });
  }) as unknown as typeof fetch;
  mockFetchMobileJourney.mockImplementation(jest.requireActual("@/lib/journey").fetchMobileJourney);
  await rememberJourneyConnectable("user_a");

  app = await renderRouter(ROUTES, { initialUrl: "/" });
  await flush();
  await flush();

  expect(requested).toEqual([`${HOSTED_GATEWAY_URL}/api/journey?runtimeSlot=${slot}`]);
  expect(app.getSegments()).toEqual(CHAT_SCREEN);
  expect(rootStackRoutes()).toEqual(["(drawer)"]);
  expect(await wasJourneyConnectable("user_a")).toBe(true);
});

it("opens the gate on plans from Billing's See plans, with nothing of the shell under it (7.3b)", async () => {
  const settle = await launchFromMemory();
  await settle({ status: "ok", journey: { phase: "ready", detail: "detail", nextAction: { kind: "open" } } });
  await flush();
  await act(async () => { router.push("/settings-detail/billing" as never); });
  // The plan has ended: the gate asks again and gets that answer.
  mockFetchMobileJourney.mockResolvedValue(PLAN_ENDED);

  await act(async () => { fireEvent.press(screen.getByText("See plans")); });
  await flush();

  expect(rootStackRoutes()).toEqual(["index"]);
  expect(app.getSegments()).toEqual([]);
  expect(screen.getByTestId("journey-gate").props.children).toBe("plan_required");
  expect(screen.getByTestId("plans-on-arrival")).toBeTruthy();
  expect(await wasJourneyConnectable("user_a")).toBe(false);
});

it("stays on the computer when the live journey confirms the remembered answer", async () => {
  const settle = await launchFromMemory();

  await settle({ status: "ok", journey: { phase: "ready", detail: "detail", nextAction: { kind: "open" } } });
  await flush();

  expect(app.getSegments()).toEqual(CHAT_SCREEN);
  expect(rootStackRoutes()).toEqual(["(drawer)"]);
});
