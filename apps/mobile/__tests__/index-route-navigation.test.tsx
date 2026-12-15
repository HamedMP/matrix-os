// Drives the real startup gate (`app/index.tsx`) through Expo Router's own
// navigators, over a stand-in of the shell's route tree. The chat screen also
// answers at `/`, so only real routing shows where the gate's redirects land.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, screen } from "@testing-library/react-native";
import { router, Slot, Stack } from "expo-router";
import { Tabs } from "expo-router/tabs";
import { renderRouter, type RenderRouterResult } from "expo-router/testing-library";

const mockFetchMobileJourney = jest.fn();

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isSignedIn: true, userId: "user_a", getToken: async () => "session-token", signOut: jest.fn() }),
  getClerkInstance: () => ({ user: { id: "user_a" } }),
}));
jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://example.test",
  getSelectedGatewayConnection: async () => ({ url: "https://example.test" }),
  isHostedGatewayUrl: (url: string) => url.startsWith("https://example.test"),
  getMobileJourneyGatewayUrl: (url: string) => url,
}));
jest.mock("@/lib/journey", () => ({
  ...jest.requireActual("@/lib/journey"),
  fetchMobileJourney: (...args: unknown[]) => mockFetchMobileJourney(...args),
}));
jest.mock("@/components/auth/SignInScreen", () => ({ SignInScreen: () => null }));
// Expo Router's test helpers swap the app's Reanimated stand-in for one the
// gate's screens cannot load. Which phase the gate is handed is what matters
// here; how it draws each phase is covered in index-route.test.tsx.
jest.mock("@/components/JourneyGate", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    JourneyGate: ({ result }: { result: { status: string; journey?: { phase: string } } | null }) => (
      <Text testID="journey-gate">{result === null ? "loading" : result.journey?.phase ?? result.status}</Text>
    ),
  };
});

import Index from "../app/index";
import { rememberJourneyConnectable, wasJourneyConnectable } from "../lib/journey-cache";

const Empty = () => null;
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
  "settings-detail/billing": Empty,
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

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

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

it("stays on the computer when the live journey confirms the remembered answer", async () => {
  const settle = await launchFromMemory();

  await settle({ status: "ok", journey: { phase: "ready", detail: "detail", nextAction: { kind: "open" } } });
  await flush();

  expect(app.getSegments()).toEqual(CHAT_SCREEN);
  expect(rootStackRoutes()).toEqual(["(drawer)"]);
});
