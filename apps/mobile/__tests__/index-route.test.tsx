import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockReplace = jest.fn();
const mockShowGate = jest.fn();
const mockFetchMobileJourney = jest.fn();
let mockHostedGateway = true;
let mockGatewayUrl = "https://example.test";
let mockRuntimeSlot: string | undefined;
let mockSignedInUserId: string | null = "user_a";
let mockSignedIn = true;

// Expo Router hands out the same router and navigation container on every render.
const mockRouter = { replace: (...args: unknown[]) => mockReplace(...args) };
const mockNavigation = { name: "navigation container" };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useNavigationContainerRef: () => mockNavigation, useLocalSearchParams: () => ({}) }));
// Where the way back to the gate lands is checked with Expo Router's own
// navigators in index-route-navigation.test.tsx.
jest.mock("@/lib/root-navigation", () => ({ showGateFromRoot: (...args: unknown[]) => mockShowGate(...args) }));
jest.mock("@clerk/clerk-expo", () => ({
  // @clerk/clerk-expo wraps getToken in a new function on every render.
  useAuth: () => ({ isSignedIn: mockSignedIn, userId: "user_a", getToken: () => mockGetToken(), signOut: jest.fn() }),
  getClerkInstance: () => ({ user: mockSignedInUserId ? { id: mockSignedInUserId } : null }),
}));
jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://example.test",
  getSelectedGatewayConnection: async () => ({ url: mockHostedGateway ? mockGatewayUrl : "http://10.0.0.2:4000" }),
  isHostedGatewayUrl: (url: string) => url.startsWith("https://example.test"),
  getMobileJourneyGatewayUrl: (url: string) => url,
  // Which slot a selected computer names is covered in storage.test.ts.
  getMobileJourneyRuntimeSlot: () => mockRuntimeSlot,
}));
jest.mock("@/lib/journey", () => ({
  ...jest.requireActual("@/lib/journey"),
  fetchMobileJourney: (...args: unknown[]) => mockFetchMobileJourney(...args),
}));
jest.mock("@/components/auth/SignInScreen", () => ({ SignInScreen: () => null }));

import Index from "../app/index";
import { mobileQueryClient } from "../lib/query-client";
import { mobileQueryKeys } from "../lib/requests";
import { PROVISION_START_MESSAGES } from "../lib/journey";
import { rememberJourneyConnectable, wasJourneyConnectable } from "../lib/journey-cache";

const mockGetToken = jest.fn(async () => "session-token");
const journey = (phase: string) => ({ status: "ok", journey: { phase, detail: "detail", nextAction: { kind: "wait" } } });

/** A journey request that stays in flight until the test settles it. */
function pendingJourney() {
  let settle!: (value: unknown) => void;
  mockFetchMobileJourney.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
  return (value: unknown) => act(async () => { settle(value); });
}

const flush = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });

beforeEach(async () => {
  jest.clearAllMocks();
  mockHostedGateway = true;
  mockGatewayUrl = "https://example.test";
  mockRuntimeSlot = undefined;
  mockSignedInUserId = "user_a";
  mockSignedIn = true;
  await AsyncStorage.clear();
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

it("holds the gate until the journey answers when nothing is remembered", async () => {
  const settle = pendingJourney();
  render(<Index />);
  await flush();

  expect(mockReplace).not.toHaveBeenCalled();
  expect(screen.getByTestId("journey-loading")).toBeTruthy();

  await settle(journey("ready"));
  expect(mockReplace).toHaveBeenCalledWith("/(drawer)");
  expect(await wasJourneyConnectable("user_a")).toBe(true);
});

it("asks for the computer again when a new one is ready, so Chat does not open without it", async () => {
  const computers = mobileQueryKeys.activeComputer("user_a");
  mobileQueryClient.setQueryData(computers, null);
  mockFetchMobileJourney.mockResolvedValue(journey("ready"));
  render(<Index />);
  await flush();

  expect(mockReplace).toHaveBeenCalledWith("/(drawer)");
  expect(mobileQueryClient.getQueryState(computers)?.isInvalidated).toBe(true);
  mobileQueryClient.clear();
});

it("opens the shell on a remembered answer without waiting for the journey", async () => {
  await rememberJourneyConnectable("user_a");
  const settle = pendingJourney();
  render(<Index />);
  await flush();

  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith("/(drawer)");

  await settle(journey("ready"));
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockShowGate).not.toHaveBeenCalled();
});

it("does not use an answer remembered for someone else", async () => {
  await rememberJourneyConnectable("user_b");
  pendingJourney();
  render(<Index />);
  await flush();

  expect(mockReplace).not.toHaveBeenCalled();
});

it("comes back to the gate when the remembered computer is no longer connectable", async () => {
  await rememberJourneyConnectable("user_a");
  const settle = pendingJourney();
  const view = render(<Index />);
  await flush();
  // The shell has replaced this screen by the time the journey answers.
  view.unmount();

  await settle(journey("plan_required"));

  expect(mockShowGate).toHaveBeenCalledWith(mockNavigation);
  expect(await wasJourneyConnectable("user_a")).toBe(false);
});

it("comes back to the gate when the session is no longer accepted", async () => {
  await rememberJourneyConnectable("user_a");
  const settle = pendingJourney();
  render(<Index />);
  await flush();

  await settle({ status: "unauthorized" });

  expect(mockShowGate).toHaveBeenCalledWith(mockNavigation);
  expect(await wasJourneyConnectable("user_a")).toBe(false);
});

it("ignores a late answer once someone else is signed in", async () => {
  await rememberJourneyConnectable("user_a");
  const settle = pendingJourney();
  render(<Index />);
  await flush();
  mockSignedInUserId = "user_b";
  await rememberJourneyConnectable("user_b");

  await settle(journey("plan_required"));

  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockShowGate).not.toHaveBeenCalled();
  expect(await wasJourneyConnectable("user_b")).toBe(true);
});

it("does not remember a late ready answer for a user who is no longer signed in", async () => {
  await rememberJourneyConnectable("user_a");
  const settle = pendingJourney();
  render(<Index />);
  await flush();
  mockSignedInUserId = "user_b";
  await rememberJourneyConnectable("user_b");

  await settle(journey("ready"));

  expect(await wasJourneyConnectable("user_b")).toBe(true);
});

it("ignores a late answer once another computer is selected", async () => {
  await rememberJourneyConnectable("user_a");
  const settle = pendingJourney();
  render(<Index />);
  await flush();
  mockGatewayUrl = "https://example.test/vm/other";

  await settle(journey("plan_required"));

  // The answer is still true of the account, so the next launch asks again;
  // it just does not pull the user out of the computer they have since chosen.
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockShowGate).not.toHaveBeenCalled();
  expect(await wasJourneyConnectable("user_a")).toBe(false);
});

it("stays in the shell on a remembered answer when the journey cannot be reached", async () => {
  await rememberJourneyConnectable("user_a");
  const settle = pendingJourney();
  render(<Index />);
  await flush();

  await settle({ status: "unreachable" });

  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockShowGate).not.toHaveBeenCalled();
  expect(await wasJourneyConnectable("user_a")).toBe(true);
});

it("stays in the shell on a remembered answer when the new one is not recognised", async () => {
  await rememberJourneyConnectable("user_a");
  const settle = pendingJourney();
  render(<Index />);
  await flush();

  await settle({ status: "unrecognized" });

  expect(mockShowGate).not.toHaveBeenCalled();
  expect(await wasJourneyConnectable("user_a")).toBe(true);
});

describe("when Clerk never hands over a session token", () => {
  beforeEach(() => { jest.useFakeTimers({ doNotFake: ["setImmediate", "queueMicrotask"] }); });
  afterEach(() => { jest.useRealTimers(); });
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

  it("stops loading and offers to try again", async () => {
    mockGetToken.mockReturnValueOnce(new Promise<string>(() => undefined));
    render(<Index />);
    await flush();
    expect(screen.getByTestId("journey-loading")).toBeTruthy();

    await wait(15_000);
    expect(screen.queryByTestId("journey-loading")).toBeNull();
    expect(mockFetchMobileJourney).not.toHaveBeenCalled();

    mockFetchMobileJourney.mockResolvedValue(journey("plan_required"));
    fireEvent.press(screen.getByTestId("journey-check-connection"));
    await flush();
    await wait(1_000);
    expect(screen.getByTestId("journey-refresh")).toBeTruthy();
  });

  it("frees the Set up button and says why nothing started", async () => {
    mockFetchMobileJourney.mockResolvedValue({
      status: "ok",
      journey: { phase: "install_choices_required", detail: "d", nextAction: { kind: "start_provision" } },
    });
    render(<Index />);
    await flush();
    await wait(100);
    // One token for the start that never comes; the check after it gets its own.
    mockGetToken.mockReturnValueOnce(new Promise<string>(() => undefined));
    fireEvent.press(screen.getByTestId("journey-start"));
    await wait(15_000);
    await flush();

    expect(screen.getByText(PROVISION_START_MESSAGES.unreachable)).toBeTruthy();
    expect(screen.getByTestId("journey-start").props.accessibilityState?.busy).toBe(false);
  });
});

it("shows the onboarding phase when the computer is not ready and nothing is remembered", async () => {
  mockFetchMobileJourney.mockResolvedValue(journey("plan_required"));
  render(<Index />);
  await flush();

  expect(mockReplace).not.toHaveBeenCalled();
  // The gate's own screen for that phase, whatever its wording.
  expect(screen.getByTestId("journey-refresh")).toBeTruthy();
  expect(screen.queryByTestId("journey-loading")).toBeNull();
  expect(await wasJourneyConnectable("user_a")).toBe(false);
});

it("enters a self-hosted computer without asking for a journey", async () => {
  mockHostedGateway = false;
  render(<Index />);
  await flush();

  expect(mockReplace).toHaveBeenCalledWith("/(drawer)");
  expect(mockFetchMobileJourney).not.toHaveBeenCalled();
});

it("waits on the startup screen while it looks for a self-hosted computer, signed out", async () => {
  mockSignedIn = false;
  render(<Index />);

  expect(screen.getByTestId("startup-screen")).toBeTruthy();
  await flush();
});

it("explains a free start the platform refused instead of silently reloading", async () => {
  mockFetchMobileJourney.mockResolvedValue({
    status: "ok",
    journey: { phase: "install_choices_required", detail: "Set up your free Matrix computer.", nextAction: { kind: "start_provision" } },
  });
  const realFetch = global.fetch;
  const fetchSpy = jest.fn(async () => new Response(JSON.stringify({ error: "provisioning_unavailable" }), { status: 503 }));
  global.fetch = fetchSpy as unknown as typeof fetch;
  try {
    render(<Index />);
    await flush();
    fireEvent.press(screen.getByTestId("journey-start"));
    await flush();
    await flush();

    expect(fetchSpy).toHaveBeenCalledWith("https://example.test/api/journey/retry-provision", expect.objectContaining({ method: "POST" }));
    expect(screen.getByText("Matrix can’t start new computers right now. Try again in a few minutes.")).toBeTruthy();
    expect(screen.getByTestId("journey-start")).toBeTruthy();
  } finally {
    global.fetch = realFetch;
  }
});

it("checks and starts the selected computer, not the account's main one", async () => {
  mockRuntimeSlot = "lab-2";
  mockFetchMobileJourney.mockResolvedValue({
    status: "ok",
    journey: { phase: "install_choices_required", detail: "Set up your free Matrix computer.", nextAction: { kind: "start_provision" } },
  });
  const realFetch = global.fetch;
  const fetchSpy = jest.fn(async () => new Response(JSON.stringify({ status: "started" }), { status: 200 }));
  global.fetch = fetchSpy as unknown as typeof fetch;
  try {
    render(<Index />);
    await flush();
    fireEvent.press(screen.getByTestId("journey-start"));
    await flush();
    await flush();

    expect(mockFetchMobileJourney).toHaveBeenCalledWith("https://example.test", "session-token", "lab-2");
    expect(mockFetchMobileJourney.mock.calls.every((call) => call[2] === "lab-2")).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith("https://example.test/api/journey/retry-provision", expect.objectContaining({
      body: JSON.stringify({ runtimeSlot: "lab-2" }),
    }));
  } finally {
    global.fetch = realFetch;
  }
});

it("asks for the journey once per check, though every render brings a new getToken", async () => {
  mockFetchMobileJourney.mockResolvedValue(journey("plan_required"));
  render(<Index />);
  await flush();
  await flush();
  await flush();

  expect(screen.getByTestId("journey-refresh")).toBeTruthy();
  expect(mockFetchMobileJourney).toHaveBeenCalledTimes(1);
});

describe("starting a free computer", () => {
  const setUp = { status: "ok", journey: { phase: "install_choices_required", detail: "Set up your free Matrix computer.", nextAction: { kind: "start_provision" } } };
  const realFetch = global.fetch;
  let settleStart: (response: Response) => Promise<void>;
  const busyResponse = () => new Response(JSON.stringify({ error: "busy" }), { status: 503 });

  /** The next retry-provision request stays in flight until the test answers it. */
  function pendingStart() {
    let resolve!: (response: Response) => void;
    (global.fetch as jest.Mock).mockReturnValueOnce(new Promise<Response>((r) => { resolve = r; }));
    settleStart = (response) => act(async () => { resolve(response); });
  }

  beforeEach(() => {
    global.fetch = jest.fn(async () => busyResponse()) as unknown as typeof fetch;
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  const busy = (testID: string) => screen.getByTestId(testID).props.accessibilityState?.busy;

  it("keeps the capacity screen, its button busy, until Try again has its answer", async () => {
    mockFetchMobileJourney.mockResolvedValue(setUp);
    render(<Index />);
    await flush();
    fireEvent.press(screen.getByTestId("journey-start"));
    expect(await screen.findByTestId("journey-capacity-content")).toBeTruthy();
    expect(busy("journey-start")).toBe(false);

    pendingStart();
    fireEvent.press(screen.getByTestId("journey-start"));
    await flush();
    expect(screen.getByTestId("journey-capacity-content")).toBeTruthy();
    expect(screen.queryByTestId("journey-set-up-content")).toBeNull();
    expect(busy("journey-start")).toBe(true);

    const settleJourney = pendingJourney();
    await settleStart(busyResponse());
    await flush();
    expect(screen.getByTestId("journey-capacity-content")).toBeTruthy();
    expect(screen.queryByTestId("journey-loading")).toBeNull();
    expect(busy("journey-start")).toBe(true);

    await settleJourney(setUp);
    expect(screen.getByTestId("journey-capacity-content")).toBeTruthy();
    expect(busy("journey-start")).toBe(false);
  });

  it("goes from Set up straight to building once the start is accepted", async () => {
    mockFetchMobileJourney.mockResolvedValue(setUp);
    render(<Index />);
    await flush();

    pendingStart();
    fireEvent.press(screen.getByTestId("journey-start"));
    await flush();
    const settleJourney = pendingJourney();
    await settleStart(new Response(JSON.stringify({ status: "started" }), { status: 200 }));
    await flush();
    expect(screen.getByTestId("journey-set-up-content")).toBeTruthy();
    expect(screen.queryByTestId("journey-loading")).toBeNull();
    expect(busy("journey-start")).toBe(true);

    await settleJourney(journey("provisioning"));
    expect(screen.getByTestId("journey-building-content")).toBeTruthy();
  });
});
