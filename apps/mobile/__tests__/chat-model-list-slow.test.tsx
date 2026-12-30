import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { AppState } from "react-native";

import ChatScreenRoute from "../app/(drawer)/(tabs)/(chats)/index";
import { ActiveChatProvider } from "../components/chat/active-chat";
import { MODEL_CHECK_EVERY_MS, MODEL_WAIT_LIMIT_MS } from "../components/chat/ModelReadiness";
import { useChatProviderCatalog } from "../lib/queries/use-chat-provider-catalog";
import { mobileQueryClient } from "../lib/query-client";

import { catalogOf, matrixInstance, SONNET } from "./model-test-catalog";
import { disposeTestQueryClient } from "./query-test-cleanup";

// The Chats screen on a computer that is slow to list its models, or does not
// list them at all. The app's own request, with its time limit and retry, runs
// here; only the network behind it is replaced.

const mockFetchComputer = jest.fn();
let mockFocused = true;

jest.mock("@clerk/clerk-expo", () => ({
  // A new function on every render, as the real one is.
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => "session-token" }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests", () => ({
  mobileQueryKeys: (jest.requireActual("@/lib/requests/query-keys") as typeof import("@/lib/requests/query-keys")).mobileQueryKeys,
  fetchActiveComputer: () => mockFetchComputer(),
  fetchChatProviderCatalog: (jest.requireActual("@/lib/requests/canonical-chat") as typeof import("@/lib/requests/canonical-chat")).fetchChatProviderCatalog,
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

const TAKING_LONGER = "Models are taking longer to load…";
const NOT_LOADED = "Models couldn’t be loaded.";
const computer = { handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" };
// Complete, as the app checks what it receives.
const ready = {
  ...catalogOf(matrixInstance([[SONNET.model, "Sonnet 5"]], { connectionState: "ready", defaultSelection: SONNET })),
  drivers: [{ kind: "matrix_pi", displayName: "Pi", adapterVersion: "1.0.0", capabilityClass: "system_agent" }],
};

/** The platform ends a request the computer has not answered by then. */
const PLATFORM_LIMIT_MS = 30_000;
/** Long enough for a request to be answered and drawn, and far shorter than the pause between checks. */
const SETTLE_MS = 100;
const originalAppState = Object.getOwnPropertyDescriptor(AppState, "currentState")!;
const originalTimeout = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
const originalFetch = globalThis.fetch;

let client: QueryClient;
/** When the computer can list its models, in milliseconds after it is first asked. Null: never. */
let listedAfterMs: number | null;
let network: { asked: number; waiting: number; mostAtOnce: number; abandoned: number; firstAskedAt: number | null };

/** The platform in front of the computer: passes the list on once it is there, or answers 502 at its limit. */
function askPlatform(signal: AbortSignal): Promise<Response> {
  const askedAt = Date.now();
  network.firstAskedAt ??= askedAt;
  network.asked += 1;
  network.waiting += 1;
  network.mostAtOnce = Math.max(network.mostAtOnce, network.waiting);
  const listedAt = listedAfterMs === null ? Infinity : network.firstAskedAt + listedAfterMs;
  const waitMs = Math.max(0, listedAt - askedAt);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      network.waiting -= 1;
      resolve(waitMs < PLATFORM_LIMIT_MS
        ? { ok: true, status: 200, json: async () => ready } as Response
        : { ok: false, status: 502, json: async () => ({ error: "VPS unreachable" }) } as Response);
    }, Math.min(waitMs, PLATFORM_LIMIT_MS));
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      // The computer is not told: it goes on working on an answer nobody reads.
      network.waiting -= 1;
      network.abandoned += 1;
      reject(new Error("Aborted"));
    });
  });
}

const element = () => (
  <QueryClientProvider client={client}><ActiveChatProvider><ChatScreenRoute /></ActiveChatProvider></QueryClientProvider>
);
const modelButton = () => screen.getByRole("button", { name: "Model" });
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

async function openChat() {
  render(element());
  await wait(SETTLE_MS);
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  notifyManager.setNotifyFunction((notify) => { act(notify); });
  client = new QueryClient({ defaultOptions: mobileQueryClient.getDefaultOptions() });
  mockFocused = true;
  mockFetchComputer.mockReset().mockResolvedValue(computer);
  listedAfterMs = null;
  network = { asked: 0, waiting: 0, mostAtOnce: 0, abandoned: 0, firstAskedAt: null };
  // React Native has none, so the app counts the time itself.
  Object.defineProperty(AbortSignal, "timeout", { value: undefined, configurable: true, writable: true });
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true, writable: true });
  globalThis.fetch = jest.fn((_url: unknown, init?: RequestInit) => askPlatform(init!.signal as AbortSignal)) as never;
});
afterEach(async () => {
  cleanup();
  await disposeTestQueryClient(client);
  globalThis.fetch = originalFetch;
  if (originalTimeout) Object.defineProperty(AbortSignal, "timeout", originalTimeout);
  Object.defineProperty(AppState, "currentState", originalAppState);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe("a chat opened on a computer that is slow to list its models", () => {
  it("offers the model once a list that took 31 seconds is there, with one read at a time", async () => {
    listedAfterMs = 31_500;
    await openChat();
    expect(modelButton().props.accessibilityValue.text).toBe("Checking models…");

    await wait(PLATFORM_LIMIT_MS);
    expect(screen.getByText(TAKING_LONGER)).toBeTruthy();

    await wait(MODEL_CHECK_EVERY_MS);
    expect(modelButton().props.accessibilityState.disabled).toBe(false);
    expect(modelButton().props.accessibilityValue.text).toBe("Matrix AI · Sonnet 5");
    expect(screen.queryByText(TAKING_LONGER)).toBeNull();
    expect(network).toMatchObject({ mostAtOnce: 1, abandoned: 0 });
  });

  it("stops after the limit, says the models were not loaded, and starts over on Try again", async () => {
    await openChat();
    await wait(PLATFORM_LIMIT_MS + MODEL_WAIT_LIMIT_MS - MODEL_CHECK_EVERY_MS);
    // The line holds still through every new read.
    expect(screen.getByText(TAKING_LONGER)).toBeTruthy();
    expect(modelButton().props.accessibilityValue.text).toBe("Choose a model");

    await wait(MODEL_CHECK_EVERY_MS * 2 + PLATFORM_LIMIT_MS * 2);
    expect(screen.queryByText(TAKING_LONGER)).toBeNull();
    expect(screen.getByText(NOT_LOADED)).toBeTruthy();
    const asked = network.asked;
    await wait(MODEL_WAIT_LIMIT_MS);
    expect(network).toMatchObject({ asked, mostAtOnce: 1, abandoned: 0 });

    listedAfterMs = 0;
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    await wait(SETTLE_MS);
    expect(modelButton().props.accessibilityState.disabled).toBe(false);
    expect(screen.queryByText(NOT_LOADED)).toBeNull();
  });

  it("reads the models again on the way back to the chat after a read failed", async () => {
    await openChat();
    mockFocused = false;
    screen.rerender(element());
    // Both tries end while another screen is in front, and nothing more is asked there.
    await wait(PLATFORM_LIMIT_MS * 2 + MODEL_CHECK_EVERY_MS);
    const asked = network.asked;
    await wait(MODEL_WAIT_LIMIT_MS);
    expect(network.asked).toBe(asked);

    listedAfterMs = 0;
    mockFocused = true;
    screen.rerender(element());
    await wait(SETTLE_MS);
    expect(network.asked).toBe(asked + 1);
    expect(modelButton().props.accessibilityState.disabled).toBe(false);
  });

  it("goes on asking for the computer itself when that is what could not be read", async () => {
    listedAfterMs = 0;
    mockFetchComputer.mockRejectedValue(new Error("Computer unavailable."));
    await openChat();
    await wait(MODEL_CHECK_EVERY_MS);
    expect(screen.getByText(TAKING_LONGER)).toBeTruthy();
    expect(network.asked).toBe(0);

    mockFetchComputer.mockResolvedValue(computer);
    await wait(MODEL_CHECK_EVERY_MS + SETTLE_MS);
    expect(modelButton().props.accessibilityState.disabled).toBe(false);
    expect(network.asked).toBe(1);
  });

  it("does not hold a chat's messages back while it reads again after a failure", async () => {
    const { result } = renderHook(() => useChatProviderCatalog(), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await wait(SETTLE_MS);
    expect(result.current).toMatchObject({ isPending: true, isUnread: false });

    await wait(PLATFORM_LIMIT_MS * 2 + MODEL_CHECK_EVERY_MS);
    void act(() => { void result.current.recheck(); });
    await wait(SETTLE_MS);
    expect(result.current).toMatchObject({ isFetching: true, isPending: false, isUnread: true });
  });
});
