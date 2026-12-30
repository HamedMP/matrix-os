import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react-native";

import { NotificationRouter } from "../components/NotificationRouter";

// The account's computer is read for real here: the router and what it draws
// both read it, and one of them must not make the other read it again.
const mockFetchActiveComputer = jest.fn();
jest.mock("micromark", () => ({ micromark: jest.fn() }));
jest.mock("micromark-extension-gfm", () => ({ gfm: jest.fn(), gfmHtml: jest.fn() }));
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => "session-token" }),
}));
jest.mock("@/app/_layout", () => ({
  useGateway: () => ({ gateway: { url: "https://app.matrix-os.com", name: "Matrix OS" }, client: { getAuthToken: async () => "session-token" } }),
}));
jest.mock("expo-router", () => ({
  useNavigationContainerRef: () => mockNavigation,
  useRouter: () => mockNavigation,
  useSegments: () => mockSegments,
  useGlobalSearchParams: () => mockParams,
}));
const mockNavigation = {};
const mockSegments = ["(drawer)", "(tabs)", "(chats)"];
const mockParams = {};
jest.mock("@/lib/notification-navigation", () => ({}));
jest.mock("@/lib/canonical-chat-session-context", () => ({
  useCanonicalChatSession: () => ({ activeChatId: null, selectChat: jest.fn() }),
}));
jest.mock("@/lib/requests", () => ({
  ...jest.requireActual("@/lib/requests"),
  fetchActiveComputer: (...args: unknown[]) => mockFetchActiveComputer(...args),
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
afterEach(() => { cleanup(); client.clear(); });

it("reads the account's computer once when it cannot be read, not again and again", async () => {
  // Only the first few reads are answered: with a read that starts the next one, this would not end.
  mockFetchActiveComputer.mockImplementation(async () => {
    if (mockFetchActiveComputer.mock.calls.length > 5) return new Promise(() => undefined);
    throw new Error("Computers unavailable. Try again.");
  });
  render(<QueryClientProvider client={client}><NotificationRouter connected setGateway={jest.fn()} /></QueryClientProvider>);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });

  expect(mockFetchActiveComputer).toHaveBeenCalledTimes(1);
});
