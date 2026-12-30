import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockFetchActiveComputer = jest.fn();
const mockShowGate = jest.fn();
const mockNavigation = { name: "navigation container" };
jest.mock("micromark", () => ({ micromark: jest.fn() }));
jest.mock("micromark-extension-gfm", () => ({ gfm: jest.fn(), gfmHtml: jest.fn() }));
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => "session-token" }),
}));
jest.mock("expo-router", () => ({ useNavigationContainerRef: () => mockNavigation }));
jest.mock("@/lib/root-navigation", () => ({ showGateFromRoot: (...args: unknown[]) => mockShowGate(...args) }));
jest.mock("@/lib/requests", () => ({
  ...jest.requireActual("@/lib/requests"),
  fetchActiveComputer: (...args: unknown[]) => mockFetchActiveComputer(...args),
}));

import { ComputerNotice } from "../components/chat/ComputerNotice";
import { rememberJourneyConnectable, wasJourneyConnectable } from "../lib/journey-cache";
import { mobileQueryKeys } from "../lib/requests";

const COMPUTER = { handle: "amin", runtimeSlot: "primary", gatewayPath: "/vm/amin" };
const NO_COMPUTER = "Chat needs a computer to reply, and this account has none yet.";
let client: QueryClient;

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
const show = () => render(<QueryClientProvider client={client}><ComputerNotice /></QueryClientProvider>);

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  mockFetchActiveComputer.mockReset();
  mockShowGate.mockReset();
});
afterEach(() => { client.clear(); });

it("says an account without a computer can't chat yet, and opens its setup", async () => {
  // A launch on a remembered "ready" would go straight back to Chat from the gate.
  await rememberJourneyConnectable("user_a");
  mockFetchActiveComputer.mockResolvedValue(null);
  show();
  await settle();

  expect(screen.getByRole("alert").props.children).toBe(NO_COMPUTER);
  fireEvent.press(screen.getByLabelText("Set up"));
  await settle();
  expect(await wasJourneyConnectable("user_a")).toBe(false);
  expect(mockShowGate).toHaveBeenCalledWith(mockNavigation);
});

it("says nothing while the computer is being looked up, or once there is one", async () => {
  let answer!: (computer: unknown) => void;
  mockFetchActiveComputer.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  show();
  await settle();
  expect(screen.toJSON()).toBeNull();

  await act(async () => { answer(COMPUTER); });
  await settle();
  expect(screen.toJSON()).toBeNull();
});

it("does not call a kept answer 'no computer' while it is being asked again", async () => {
  client.setQueryData(mobileQueryKeys.activeComputer("user_a"), null, { updatedAt: Date.now() - 60_000 });
  let answer!: (computer: unknown) => void;
  mockFetchActiveComputer.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  show();
  await settle();
  expect(screen.queryByRole("alert")).toBeNull();

  await act(async () => { answer(null); });
  await settle();
  expect(screen.getByRole("alert").props.children).toBe(NO_COMPUTER);
});

it("leaves a computer that could not be looked up to the model picker", async () => {
  mockFetchActiveComputer.mockRejectedValue(new Error("Computers unavailable. Try again."));
  show();
  await settle();
  expect(mockFetchActiveComputer).toHaveBeenCalledTimes(1);
  expect(screen.toJSON()).toBeNull();
});
