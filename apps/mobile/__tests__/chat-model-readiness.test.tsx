import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import ChatScreenRoute from "../app/(drawer)/(tabs)/(chats)/index";
import { ActiveChatProvider } from "../components/chat/active-chat";
import { MATRIX_AI_CHECK_EVERY_MS, MATRIX_AI_WAIT_LIMIT_MS } from "../components/chat/MatrixAiReadiness";

import { catalogOf, matrixInstance, SONNET } from "./model-test-catalog";
import { disposeTestQueryClient } from "./query-test-cleanup";

// The Chats screen on a computer whose Matrix AI is still starting. The model
// list goes through the real query and picker; only the request is replaced.

const mockFetchCatalog = jest.fn();
let mockFocused = true;

jest.mock("@clerk/clerk-expo", () => ({
  // A new function on every render, as the real one is.
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => "session-token" }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests", () => ({
  mobileQueryKeys: (jest.requireActual("@/lib/requests/query-keys") as typeof import("@/lib/requests/query-keys")).mobileQueryKeys,
  fetchActiveComputer: async () => ({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" }),
  fetchChatProviderCatalog: () => mockFetchCatalog(),
}));
jest.mock("@/lib/remembered-composer-choice", () => ({
  composerChoiceScope: () => "user_a:alice",
  useRememberedComposerChoice: () => ({ ready: true, choice: null, remember: jest.fn() }),
}));
jest.mock("@/lib/queries/use-bot-chat", () => ({ useBotChat: () => ({ snapshot: null, isError: false }) }));
jest.mock("@/lib/use-shell-navigation", () => ({ useOpenSidePanel: () => jest.fn() }));
jest.mock("micromark", () => ({ micromark: jest.fn() }));
jest.mock("micromark-extension-gfm", () => ({ gfm: jest.fn(), gfmHtml: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock("@/lib/canonical-chat-session-context", () => ({
  useCanonicalChatSession: () => ({
    activeChatId: null, selectionOverride: null, setSelectionOverride: jest.fn(), selectedProjectId: null,
    setSelectedProjectId: jest.fn(), bindDraftChatId: jest.fn(), startDraftChat: jest.fn(), draftChatRequests: 0,
  }),
}));
jest.mock("@/lib/queries/use-mark-chat-read", () => ({ useMarkChatRead: jest.fn() }));
jest.mock("@/lib/queries/use-queued-chats", () => (jest.requireActual("./queued-chats-mock") as typeof import("./queued-chats-mock")).queuedChatsModule());
jest.mock("@/lib/queries/use-canonical-chat-detail", () => ({ useCanonicalChatDetail: () => ({ detail: undefined }) }));
jest.mock("@/lib/queries/use-send-chat-message", () => ({ useSendChatMessage: () => ({ mutate: jest.fn(), isPending: false }) }));
jest.mock("@/lib/queries/use-retry-chat-turn", () => ({
  useRetryChatTurn: () => ({ mutate: jest.fn(), isPending: false, isError: false, variables: undefined }),
}));
jest.mock("@/lib/queries/use-cancel-run", () => ({ useCancelRun: () => ({ mutate: jest.fn(), isPending: false }) }));
jest.mock("@/lib/queries/use-canonical-chats", () => ({ useCanonicalChats: () => ({ chats: [] }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), useIsFocused: () => mockFocused }));

const GETTING_READY = "Matrix AI is getting ready…";
const NOT_AVAILABLE = "Matrix AI isn’t available right now.";

/** What a computer lists while it cannot confirm Matrix AI yet: the engine, with no models. */
const starting = catalogOf(matrixInstance([], {
  availability: "unavailable", connectionState: "unavailable", unavailabilityReason: "runtime_unavailable",
}));
const ready = catalogOf(matrixInstance([[SONNET.model, "Sonnet 5"]], { connectionState: "ready", defaultSelection: SONNET }));

/** Long enough for a request to be answered and drawn, and far shorter than the pause between checks. */
const SETTLE_MS = 100;
const originalAppState = Object.getOwnPropertyDescriptor(AppState, "currentState")!;

let client: QueryClient;
let appStateListeners: ((state: AppStateStatus) => void)[] = [];

const element = () => (
  <QueryClientProvider client={client}><ActiveChatProvider><ChatScreenRoute /></ActiveChatProvider></QueryClientProvider>
);
const modelButton = () => screen.getByRole("button", { name: "Model" });
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const setAppState = (state: AppStateStatus) => act(async () => { for (const listener of appStateListeners) listener(state); });

async function openChat() {
  render(element());
  // The computer is asked for first, then its models.
  await wait(SETTLE_MS);
}

beforeEach(() => {
  jest.useFakeTimers();
  notifyManager.setNotifyFunction((notify) => { act(notify); });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockFetchCatalog.mockReset().mockResolvedValue(starting);
  mockFocused = true;
  appStateListeners = [];
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true, writable: true });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.push(listener);
    return { remove: () => { appStateListeners = appStateListeners.filter((entry) => entry !== listener); } } as never;
  });
});
afterEach(async () => {
  cleanup();
  await disposeTestQueryClient(client);
  Object.defineProperty(AppState, "currentState", originalAppState);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe("a chat opened before Matrix AI is ready", () => {
  it("says so beside the model button, then offers the model without a reload", async () => {
    await openChat();

    expect(modelButton().props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText(GETTING_READY)).toBeTruthy();

    await wait(MATRIX_AI_CHECK_EVERY_MS);
    expect(screen.getByText(GETTING_READY)).toBeTruthy();

    mockFetchCatalog.mockResolvedValue(ready);
    await wait(MATRIX_AI_CHECK_EVERY_MS);

    expect(screen.queryByText(GETTING_READY)).toBeNull();
    expect(modelButton().props.accessibilityState.disabled).toBe(false);
    expect(modelButton().props.accessibilityValue.text).toBe("Matrix AI · Sonnet 5");

    // Nothing is left to wait for, so nothing more is asked.
    const asked = mockFetchCatalog.mock.calls.length;
    await wait(MATRIX_AI_WAIT_LIMIT_MS);
    expect(mockFetchCatalog).toHaveBeenCalledTimes(asked);
  });

  it("keeps the button's words still while it checks", async () => {
    await openChat();
    mockFetchCatalog.mockReturnValue(new Promise(() => {}));
    await wait(MATRIX_AI_CHECK_EVERY_MS);

    expect(client.isFetching()).toBe(1);
    expect(modelButton().props.accessibilityValue.text).toBe("Choose a model");
  });

  it("goes on checking when the computer does not answer one of the checks", async () => {
    await openChat();
    mockFetchCatalog.mockRejectedValueOnce(new Error("Models unavailable."));
    await wait(MATRIX_AI_CHECK_EVERY_MS);
    expect(screen.getByText(GETTING_READY)).toBeTruthy();

    mockFetchCatalog.mockResolvedValue(ready);
    await wait(MATRIX_AI_CHECK_EVERY_MS);
    expect(modelButton().props.accessibilityState.disabled).toBe(false);
  });

  it("stops after the limit, says it is not available, and starts over on Try again", async () => {
    await openChat();
    await wait(MATRIX_AI_WAIT_LIMIT_MS + MATRIX_AI_CHECK_EVERY_MS);

    expect(screen.queryByText(GETTING_READY)).toBeNull();
    expect(screen.getByText(NOT_AVAILABLE)).toBeTruthy();
    const asked = mockFetchCatalog.mock.calls.length;
    await wait(MATRIX_AI_WAIT_LIMIT_MS);
    expect(mockFetchCatalog).toHaveBeenCalledTimes(asked);

    mockFetchCatalog.mockResolvedValue(ready);
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    await wait(SETTLE_MS);
    expect(modelButton().props.accessibilityState.disabled).toBe(false);
    expect(screen.queryByText(NOT_AVAILABLE)).toBeNull();
  });

  it("does not check while another screen is in front, and checks at once on the way back", async () => {
    await openChat();
    mockFocused = false;
    screen.rerender(element());
    await wait(SETTLE_MS);
    const asked = mockFetchCatalog.mock.calls.length;
    await wait(MATRIX_AI_WAIT_LIMIT_MS);
    expect(mockFetchCatalog).toHaveBeenCalledTimes(asked);

    mockFocused = true;
    screen.rerender(element());
    await wait(SETTLE_MS);
    expect(mockFetchCatalog).toHaveBeenCalledTimes(asked + 1);
  });

  it("does not check while the app is in the background, and checks at once on the way back", async () => {
    await openChat();
    await setAppState("background");
    const asked = mockFetchCatalog.mock.calls.length;
    await wait(MATRIX_AI_WAIT_LIMIT_MS);
    expect(mockFetchCatalog).toHaveBeenCalledTimes(asked);

    await setAppState("active");
    await wait(SETTLE_MS);
    expect(mockFetchCatalog).toHaveBeenCalledTimes(asked + 1);
  });

  it("does not call an account out of credit one that is getting ready, nor check again for it", async () => {
    mockFetchCatalog.mockResolvedValue(catalogOf(matrixInstance([[SONNET.model, "Sonnet 5", "unavailable"]], {
      availability: "unavailable", connectionState: "credit_required", unavailabilityReason: "runtime_unavailable",
    })));
    await openChat();
    await wait(MATRIX_AI_CHECK_EVERY_MS * 3);

    expect(modelButton().props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByText(GETTING_READY)).toBeNull();
    expect(mockFetchCatalog).toHaveBeenCalledTimes(1);
  });
});
