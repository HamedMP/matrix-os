import { screen, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";

import * as mockRoutes from "./project-route-test-utils";
import ProjectRoute from "../app/(drawer)/(tabs)/(chats)/projects/[projectId]";
import { catalogOf, matrixInstance } from "./model-test-catalog";

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => "session-token" }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests", () => mockRoutes.requestsModule());
jest.mock("expo-router", () => mockRoutes.expoRouterModule());
jest.mock("@expo/ui", () => mockRoutes.sheetModule());
jest.mock("micromark", () => ({ micromark: jest.fn() }));
jest.mock("micromark-extension-gfm", () => ({ gfm: jest.fn(), gfmHtml: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 62, right: 0, bottom: 34, left: 0 }),
}));
jest.mock("@/lib/use-keyboard-visible", () => ({ useKeyboardVisible: () => false }));
jest.mock("@/lib/canonical-chat-session-context", () => ({ useCanonicalChatSession: () => mockRoutes.shell }));
jest.mock("@/lib/use-session-token-warmup", () => ({
  useSessionTokenWarmup: () => mockRoutes.shell.warmSessionToken,
}));

const { requests, catalog } = mockRoutes;
const starting = catalogOf(matrixInstance([], {
  availability: "unavailable", connectionState: "unavailable", unavailabilityReason: "runtime_unavailable",
}));
const originalAppState = Object.getOwnPropertyDescriptor(AppState, "currentState")!;
const modelButton = () => screen.getByRole("button", { name: "Model" });

beforeEach(() => {
  mockRoutes.resetProjectRoute();
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true, writable: true });
});
afterEach(async () => {
  await mockRoutes.cleanupProjectRoute();
  Object.defineProperty(AppState, "currentState", originalAppState);
});

it("a project's composer waits for Matrix AI too, and offers the model once it is ready", async () => {
  requests.fetchProjectChats.mockResolvedValue({ items: [] });
  let answer = (_catalog: unknown) => {};
  requests.fetchChatProviderCatalog
    .mockResolvedValueOnce(starting)
    .mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  await mockRoutes.renderProjectRoute(<ProjectRoute />);

  await waitFor(() => expect(screen.getByText(/^Matrix AI is getting ready/)).toBeTruthy());
  expect(modelButton().props.accessibilityState.disabled).toBe(true);
  await waitFor(() => expect(requests.fetchChatProviderCatalog).toHaveBeenCalledTimes(2));

  answer(catalog);
  await waitFor(() => expect(modelButton().props.accessibilityValue.text).toBe("Matrix AI · Sonnet 5"));
  expect(screen.queryByText(/^Matrix AI is getting ready/)).toBeNull();
});
