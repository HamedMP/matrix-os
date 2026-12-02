// jest.mock calls are hoisted above these imports; the factories read the
// mock* values below only when the component runs.
import { act, render, waitFor } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";

import { NotificationRouter } from "../components/NotificationRouter";

const mockNativeTerminalView = jest.fn();
jest.mock("@/components/NativeNotificationPresence", () => ({
  NativeNotificationPresence: ({ visibleTerminal }: { visibleTerminal: unknown }) => {
    mockNativeTerminalView(visibleTerminal);
    return null;
  },
}));

const mockNavigation = { name: "root navigation" };
const mockRouter = { name: "router" };
let mockSegments: string[] = [];
let mockSearchParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  useNavigationContainerRef: () => mockNavigation,
  useRouter: () => mockRouter,
  useSegments: () => mockSegments,
  useGlobalSearchParams: () => mockSearchParams,
}));

const mockShowChatScreen = jest.fn();
const mockShowChatList = jest.fn();
const mockOpenTerminal = jest.fn();
jest.mock("@/lib/notification-navigation", () => ({
  showChatScreenFromRoot: (...args: unknown[]) => mockShowChatScreen(...args),
  showChatListFromRoot: (...args: unknown[]) => mockShowChatList(...args),
  openTerminalFromRoot: (...args: unknown[]) => mockOpenTerminal(...args),
}));

const mockSelectChat = jest.fn();
let mockActiveChatId: string | null = null;
jest.mock("@/lib/canonical-chat-session-context", () => ({
  useCanonicalChatSession: () => ({ activeChatId: mockActiveChatId, selectChat: mockSelectChat }),
}));

const ALICE = {
  handle: "alice",
  runtimeSlot: "primary",
  label: "Main Computer",
  availability: "available",
  kind: "customer",
  gatewayPath: "/vm/alice",
  capabilities: [],
};
const BOB = { ...ALICE, handle: "bob", runtimeSlot: "preview-1", label: "Preview Computer", kind: "preview", gatewayPath: "/vm/bob?runtime=preview-1" };
const mockGateway = {
  computer: ALICE as typeof ALICE | null,
  gatewayUrl: "https://app.matrix-os.com/vm/alice",
  isComputerPending: false,
  userId: "user_1",
  session: jest.fn(async () => ({ token: "clerk-token", gatewayUrl: "https://app.matrix-os.com/vm/alice" })),
};
jest.mock("@/lib/queries/use-active-gateway", () => ({ useActiveGateway: () => mockGateway }));

const mockFetchComputers = jest.fn();
const mockFetchTerminalSessions = jest.fn();
const mockFetchThreadTerminalSession = jest.fn();
const mockChatExists = jest.fn();
jest.mock("@/lib/requests", () => ({
  chatExists: (...args: unknown[]) => mockChatExists(...args),
  fetchComputers: (...args: unknown[]) => mockFetchComputers(...args),
  fetchTerminalSessions: (...args: unknown[]) => mockFetchTerminalSessions(...args),
  fetchThreadTerminalSession: (...args: unknown[]) => mockFetchThreadTerminalSession(...args),
  mobileQueryKeys: { activeComputer: (userId: string) => ["mobile", "computers", "active", userId] },
}));

const mockSaveSelectedHostedComputer = jest.fn();
jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://app.matrix-os.com",
  saveSelectedHostedComputer: (...args: unknown[]) => mockSaveSelectedHostedComputer(...args),
}));

const mockInvalidateQueries = jest.fn();
const mockGetQueryData = jest.fn();
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries, getQueryData: mockGetQueryData }),
}));
/** The computer the phone saved last, which the active-computer query reads back when refreshed. */
let mockSavedComputer: typeof ALICE | null = null;
const ACTIVE_COMPUTER_KEY = JSON.stringify(["mobile", "computers", "active", "user_1"]);
const gatewayOf = (computer: typeof ALICE) => ({
  id: `matrix-os-cloud:${computer.runtimeSlot}:${computer.handle}`,
  url: `https://app.matrix-os.com${computer.gatewayPath}`,
});

const CHAT_ID = "chat_mobile_reply";
const THREAD_ID = "thread_mobile_attention";
const TERMINAL = "tws_00000000000000000000000000000001:tt_00000000000000000000000000000001";
const CHAT_SCREEN = ["(drawer)", "(tabs)", "(chats)"];
const NOTIFICATION_ID = "0b4f2f3c-6a1e-4d55-9a57-2f1d1c3b5e7a";

const notifications = Notifications as jest.Mocked<typeof Notifications>;
const setGateway = jest.fn();
let openedRequest: jest.SpyInstance;
let connected = true;

function tap(data: unknown, identifier = "n1", actionIdentifier = Notifications.DEFAULT_ACTION_IDENTIFIER) {
  return {
    actionIdentifier,
    notification: { request: { identifier, content: { data } } },
  } as unknown as Notifications.NotificationResponse;
}

const chatTap = (handle?: string, runtimeSlot?: string) => tap(handle
  ? { v: 1, notificationId: NOTIFICATION_ID, handle, runtimeSlot, target: { type: "chat", chatId: CHAT_ID } }
  : { category: "message", chatId: CHAT_ID });
const threadTap = () => tap({ category: "agent", threadId: THREAD_ID, chatId: "coding-agents" });

/** What the app hands the listener when a notification is tapped while it runs. */
function tapWhileRunning(response: Notifications.NotificationResponse) {
  const listener = notifications.addNotificationResponseReceivedListener.mock.calls.at(-1)![0];
  act(() => listener(response));
}

const router = () => <NotificationRouter connected={connected} setGateway={setGateway} />;

function renderRouter() {
  return render(router());
}

/** A promise the test settles itself, for a lookup still in flight. */
function deferred<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

beforeEach(() => {
  jest.clearAllMocks();
  openedRequest = jest.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, status: 204 } as Response);
  connected = true;
  mockSegments = CHAT_SCREEN;
  mockSearchParams = {};
  mockActiveChatId = null;
  mockGateway.computer = ALICE;
  mockGateway.isComputerPending = false;
  mockSavedComputer = null;
  mockGetQueryData.mockImplementation((key: unknown) => (JSON.stringify(key) === ACTIVE_COMPUTER_KEY ? mockGateway.computer : undefined));
  mockSaveSelectedHostedComputer.mockImplementation(async (computer: typeof ALICE) => {
    mockSavedComputer = computer;
    return gatewayOf(computer);
  });
  mockInvalidateQueries.mockImplementation(async () => {
    if (mockSavedComputer) mockGateway.computer = mockSavedComputer;
  });
  notifications.getLastNotificationResponse.mockReturnValue(null);
  mockFetchTerminalSessions.mockResolvedValue([{ id: TERMINAL }]);
  mockFetchThreadTerminalSession.mockResolvedValue(TERMINAL);
  mockChatExists.mockResolvedValue(true);
});

afterEach(() => { openedRequest.mockRestore(); });

describe("a notification acknowledged on the gateway", () => {
  it("sends the exact authenticated event acknowledgment after routing a cold-start tap", async () => {
    notifications.getLastNotificationResponse.mockReturnValue(chatTap("alice", "primary"));
    renderRouter();
    await waitFor(() => expect(openedRequest).toHaveBeenCalledWith(
      "https://app.matrix-os.com/vm/alice/api/notifications/" + NOTIFICATION_ID + "/opened",
      expect.objectContaining({ method: "POST", headers: { Authorization: "Bearer clerk-token" } }),
    ));
    expect(mockShowChatScreen.mock.invocationCallOrder[0]).toBeLessThan(openedRequest.mock.invocationCallOrder[0]);
  });

  it("does not acknowledge when the target could not be confirmed", async () => {
    mockChatExists.mockResolvedValue(false);
    renderRouter();
    tapWhileRunning(chatTap("alice", "primary"));
    await waitFor(() => expect(mockShowChatList).toHaveBeenCalled());
    expect(openedRequest).not.toHaveBeenCalled();
  });

  it("still opens an earlier v1 tap whose runtime is unknown without acknowledging it on a guessed runtime", async () => {
    renderRouter();
    tapWhileRunning(chatTap("alice"));
    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalled());
    expect(mockSelectChat).toHaveBeenCalledWith(CHAT_ID);
    expect(openedRequest).not.toHaveBeenCalled();
  });

  it("does not read or acknowledge a staging tap through a selected primary runtime of the same handle", async () => {
    mockFetchComputers.mockResolvedValue({
      items: [ALICE, { ...ALICE, runtimeSlot: "staging", gatewayPath: "/vm/alice?runtime=staging" }],
      selectedSlot: "primary",
    });
    renderRouter();
    tapWhileRunning(chatTap("alice", "staging"));
    await waitFor(() => expect(mockShowChatList).toHaveBeenCalled());
    expect(mockChatExists).not.toHaveBeenCalled();
    expect(openedRequest).not.toHaveBeenCalled();
  });
});

describe("tapping a notification while the app runs", () => {
  it("opens the chat it names and forgets the tap", async () => {
    renderRouter();

    tapWhileRunning(chatTap());

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalledWith(mockNavigation, mockRouter));
    expect(mockSelectChat).toHaveBeenCalledWith(CHAT_ID);
    expect(mockSelectChat.mock.invocationCallOrder[0]).toBeLessThan(mockShowChatScreen.mock.invocationCallOrder[0]);
    expect(notifications.clearLastNotificationResponse).toHaveBeenCalled();
    expect(mockShowChatList).not.toHaveBeenCalled();
  });

  it("opens the chat list when the chat is not on the computer on screen", async () => {
    // Pushes from a computer before spec 652's A2 do not say which computer sent them.
    mockChatExists.mockResolvedValue(false);
    renderRouter();

    tapWhileRunning(chatTap());

    await waitFor(() => expect(mockShowChatList).toHaveBeenCalledWith(mockNavigation, mockRouter));
    expect(mockChatExists).toHaveBeenCalledWith(
      "clerk-token", "https://app.matrix-os.com/vm/alice", CHAT_ID, expect.any(Number),
    );
    expect(mockSelectChat).not.toHaveBeenCalled();
    expect(mockShowChatScreen).not.toHaveBeenCalled();
  });

  it("still opens the chat when the computer cannot be asked about it", async () => {
    // Only the computer's own answer that it has no such chat means it is elsewhere;
    // the chat screen reports a failed connection itself.
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockChatExists.mockRejectedValue(new Error("Chat unavailable."));
    renderRouter();

    tapWhileRunning(chatTap());

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalled());
    expect(mockSelectChat).toHaveBeenCalledWith(CHAT_ID);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps the open chat as it is when the notification is about it", async () => {
    mockActiveChatId = CHAT_ID;
    renderRouter();

    tapWhileRunning(chatTap());

    // Choosing the chat again would drop the model picked for it.
    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalled());
    expect(mockSelectChat).not.toHaveBeenCalled();
  });

  it("opens the notification's chat when another chat is chosen while it is looked up", async () => {
    mockActiveChatId = CHAT_ID;
    const lookup = deferred<boolean>();
    mockChatExists.mockReturnValue(lookup.promise);
    const view = renderRouter();

    tapWhileRunning(chatTap());
    await waitFor(() => expect(mockChatExists).toHaveBeenCalled());
    mockActiveChatId = "chat_other";
    view.rerender(router());
    await act(async () => lookup.settle(true));

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalled());
    expect(mockSelectChat).toHaveBeenCalledWith(CHAT_ID);
  });

  it("opens the chat list when the notification names nothing", async () => {
    renderRouter();

    tapWhileRunning(tap({ category: "cron" }));

    await waitFor(() => expect(mockShowChatList).toHaveBeenCalledWith(mockNavigation, mockRouter));
    expect(mockSelectChat).not.toHaveBeenCalled();
  });

  it("ignores an action other than a tap", async () => {
    renderRouter();

    tapWhileRunning(tap({ chatId: CHAT_ID }, "n1", "expo.modules.notifications.actions.DISMISS"));

    await act(async () => {});
    expect(mockShowChatScreen).not.toHaveBeenCalled();
    expect(mockShowChatList).not.toHaveBeenCalled();
  });

  it("waits until the shell is on screen", async () => {
    mockSegments = ["sign-in"];
    const view = renderRouter();

    tapWhileRunning(chatTap());
    await act(async () => {});
    expect(mockShowChatScreen).not.toHaveBeenCalled();

    mockSegments = CHAT_SCREEN;
    view.rerender(router());

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalledTimes(1));
  });

  it("waits for sign-in when the shell is on screen without a connection", async () => {
    // A link can open the shell while signed out of a hosted computer; the tap
    // is kept for after sign-in instead of spent on the chat list.
    connected = false;
    mockGateway.computer = null;
    const view = renderRouter();

    tapWhileRunning(chatTap());
    await act(async () => {});
    expect(mockShowChatList).not.toHaveBeenCalled();
    expect(notifications.clearLastNotificationResponse).not.toHaveBeenCalled();

    connected = true;
    mockGateway.computer = ALICE;
    view.rerender(router());

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalledTimes(1));
    expect(mockSelectChat).toHaveBeenCalledWith(CHAT_ID);
    expect(mockShowChatList).not.toHaveBeenCalled();
  });

  it("lets a later tap win over an earlier one still being looked up", async () => {
    const LATER_CHAT = "chat_mobile_later";
    const earlier = deferred<boolean>();
    mockChatExists.mockImplementation((_token, _url, chatId) => (chatId === CHAT_ID ? earlier.promise : Promise.resolve(true)));
    renderRouter();

    tapWhileRunning(chatTap());
    tapWhileRunning(tap({ category: "message", chatId: LATER_CHAT }, "n2"));
    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalledTimes(1));
    expect(mockSelectChat).toHaveBeenCalledWith(LATER_CHAT);

    await act(async () => earlier.settle(true));
    expect(mockSelectChat).toHaveBeenCalledTimes(1);
    expect(mockShowChatScreen).toHaveBeenCalledTimes(1);
    expect(mockShowChatList).not.toHaveBeenCalled();
  });

  it("does not switch computers for an earlier tap once a later one has opened", async () => {
    const inventory = deferred<{ items: (typeof ALICE)[]; selectedSlot: null }>();
    mockFetchComputers.mockReturnValue(inventory.promise);
    renderRouter();

    tapWhileRunning(chatTap("bob"));
    tapWhileRunning(tap({ category: "message", chatId: CHAT_ID }, "n2"));
    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalledTimes(1));

    await act(async () => inventory.settle({ items: [ALICE, BOB], selectedSlot: null }));
    expect(mockSaveSelectedHostedComputer).not.toHaveBeenCalled();
    expect(setGateway).not.toHaveBeenCalled();
    expect(mockShowChatScreen).toHaveBeenCalledTimes(1);
    expect(mockShowChatList).not.toHaveBeenCalled();
  });
});

describe("a notification that launched the app", () => {
  it("opens once the sign-in gate has handed over to the shell", async () => {
    notifications.getLastNotificationResponse.mockReturnValue(chatTap());
    mockSegments = [];
    const view = renderRouter();
    await act(async () => {});
    expect(mockShowChatScreen).not.toHaveBeenCalled();

    mockSegments = CHAT_SCREEN;
    view.rerender(router());

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalledTimes(1));
    expect(mockSelectChat).toHaveBeenCalledWith(CHAT_ID);
    expect(notifications.clearLastNotificationResponse).toHaveBeenCalled();
  });

  it("waits for the computer to be known", async () => {
    notifications.getLastNotificationResponse.mockReturnValue(chatTap());
    mockGateway.isComputerPending = true;
    const view = renderRouter();
    await act(async () => {});
    expect(mockShowChatScreen).not.toHaveBeenCalled();

    mockGateway.isComputerPending = false;
    view.rerender(router());

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalledTimes(1));
  });

  it("opens once when the listener reports the same tap", async () => {
    notifications.getLastNotificationResponse.mockReturnValue(chatTap());
    renderRouter();
    tapWhileRunning(chatTap());

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalled());
    await act(async () => {});
    expect(mockShowChatScreen).toHaveBeenCalledTimes(1);
  });
});

describe("a notification about a coding-agent thread", () => {
  it("opens the terminal the thread runs in", async () => {
    renderRouter();

    tapWhileRunning(threadTap());

    await waitFor(() => expect(mockOpenTerminal).toHaveBeenCalledWith(mockNavigation, mockRouter, TERMINAL));
    expect(mockFetchThreadTerminalSession).toHaveBeenCalledWith(
      "clerk-token", "https://app.matrix-os.com/vm/alice", THREAD_ID, expect.any(Number), undefined,
    );
  });

  it("opens the chat list when the thread's terminal is not one the phone lists", async () => {
    // A chat's own terminal attaches only with that chat's context.
    mockFetchTerminalSessions.mockResolvedValue([]);
    renderRouter();

    tapWhileRunning(threadTap());

    await waitFor(() => expect(mockShowChatList).toHaveBeenCalled());
    expect(mockOpenTerminal).not.toHaveBeenCalled();
  });

  it("opens the chat list when the thread runs in no terminal", async () => {
    mockFetchThreadTerminalSession.mockResolvedValue(null);
    renderRouter();

    tapWhileRunning(threadTap());

    await waitFor(() => expect(mockShowChatList).toHaveBeenCalled());
    expect(mockOpenTerminal).not.toHaveBeenCalled();
  });

  it("opens the chat list when the thread is not on the computer on screen, or cannot be read", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockFetchThreadTerminalSession.mockRejectedValue(new Error("Thread unavailable."));
    renderRouter();

    tapWhileRunning(threadTap());

    await waitFor(() => expect(mockShowChatList).toHaveBeenCalled());
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("a notification from another computer", () => {
  const BOB_GATEWAY = { id: "matrix-os-cloud:preview-1:bob", url: "https://app.matrix-os.com/vm/bob?runtime=preview-1" };

  it.each([
    ["spec 652's payload", () => chatTap("bob")],
    ["a pre-router payload with the handle its gateway adds", () => tap({ category: "message", chatId: CHAT_ID, handle: "bob" })],
  ])("switches to that computer, then opens the chat, from %s", async (_shape, push) => {
    mockFetchComputers.mockResolvedValue({ items: [ALICE, BOB], selectedSlot: null });
    mockSaveSelectedHostedComputer.mockResolvedValue(BOB_GATEWAY);
    renderRouter();

    tapWhileRunning(push());

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalled());
    expect(mockSaveSelectedHostedComputer).toHaveBeenCalledWith(BOB);
    expect(setGateway).toHaveBeenCalledWith(BOB_GATEWAY);
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["mobile", "computers", "active", "user_1"] });
    expect(mockInvalidateQueries.mock.invocationCallOrder[0]).toBeLessThan(mockSelectChat.mock.invocationCallOrder[0]);
    // The chat is looked up on the computer just switched to.
    expect(mockChatExists).toHaveBeenCalledWith(
      "clerk-token", "https://app.matrix-os.com/vm/bob?runtime=preview-1", CHAT_ID, expect.any(Number),
    );
    expect(mockSelectChat).toHaveBeenCalledWith(CHAT_ID);
  });

  it.each([
    ["saving it", "save"],
    ["refreshing the computer on screen", "refresh"],
  ] as const)("finishes an earlier tap's switch, then opens a later tap on its own computer, when the later tap comes while %s", async (_step, held) => {
    const LATER_CHAT = "chat_mobile_later";
    const hold = deferred<void>();
    mockFetchComputers.mockResolvedValue({ items: [ALICE, BOB], selectedSlot: null });
    if (held === "save") {
      mockSaveSelectedHostedComputer.mockImplementationOnce(async (computer: typeof ALICE) => {
        await hold.promise;
        mockSavedComputer = computer;
        return gatewayOf(computer);
      });
    } else {
      mockInvalidateQueries.mockImplementationOnce(async () => {
        await hold.promise;
        mockGateway.computer = mockSavedComputer;
      });
    }
    renderRouter();

    tapWhileRunning(chatTap("bob"));
    await waitFor(() => expect(held === "save" ? mockSaveSelectedHostedComputer : mockInvalidateQueries).toHaveBeenCalled());
    tapWhileRunning(tap({ v: 1, notificationId: NOTIFICATION_ID, handle: "alice", target: { type: "chat", chatId: LATER_CHAT } }, "n2"));
    await act(async () => {});
    // The computer on screen is about to change, so the later tap waits to read it.
    expect(mockShowChatScreen).not.toHaveBeenCalled();

    await act(async () => hold.settle());

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalledTimes(1));
    expect(mockGateway.computer).toBe(ALICE);
    expect(setGateway).toHaveBeenLastCalledWith(gatewayOf(ALICE));
    expect(mockChatExists).toHaveBeenLastCalledWith(
      "clerk-token", "https://app.matrix-os.com/vm/alice", LATER_CHAT, expect.any(Number),
    );
    expect(mockSelectChat).toHaveBeenCalledTimes(1);
    expect(mockSelectChat).toHaveBeenCalledWith(LATER_CHAT);
    expect(mockShowChatList).not.toHaveBeenCalled();
  });

  it("stays on the computer on screen when the notification is from it", async () => {
    renderRouter();

    tapWhileRunning(chatTap("alice"));

    await waitFor(() => expect(mockShowChatScreen).toHaveBeenCalled());
    expect(mockFetchComputers).not.toHaveBeenCalled();
    expect(mockSaveSelectedHostedComputer).not.toHaveBeenCalled();
  });

  it("opens the chat list for a computer this account does not have", async () => {
    mockFetchComputers.mockResolvedValue({ items: [ALICE], selectedSlot: null });
    renderRouter();

    tapWhileRunning(chatTap("bob"));

    await waitFor(() => expect(mockShowChatList).toHaveBeenCalled());
    expect(mockSaveSelectedHostedComputer).not.toHaveBeenCalled();
    expect(mockSelectChat).not.toHaveBeenCalled();
  });

  it("opens the chat list when the account keeps the phone on another computer", async () => {
    // The platform's selected slot outranks the phone's own choice.
    mockFetchComputers.mockResolvedValue({ items: [ALICE, BOB], selectedSlot: "primary" });
    renderRouter();

    tapWhileRunning(chatTap("bob"));

    await waitFor(() => expect(mockShowChatList).toHaveBeenCalled());
    expect(mockSaveSelectedHostedComputer).not.toHaveBeenCalled();
    expect(setGateway).not.toHaveBeenCalled();
    expect(mockSelectChat).not.toHaveBeenCalled();
  });

  it("opens the chat list when no computer is connected", async () => {
    mockGateway.computer = null;
    renderRouter();

    tapWhileRunning(chatTap());

    await waitFor(() => expect(mockShowChatList).toHaveBeenCalled());
    expect(mockSelectChat).not.toHaveBeenCalled();
  });
});

describe("a notification that arrives while the app is open", () => {
  const QUIET = { shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false };

  function present(data: unknown) {
    const handler = notifications.setNotificationHandler.mock.calls.at(-1)![0]!;
    return handler.handleNotification(tap(data).notification);
  }

  it("stays quiet for the chat on screen", async () => {
    mockActiveChatId = CHAT_ID;
    renderRouter();

    await expect(present({ chatId: CHAT_ID })).resolves.toEqual(QUIET);
  });

  it("stays quiet for the chat on screen inside a project", async () => {
    mockActiveChatId = CHAT_ID;
    mockSegments = [...CHAT_SCREEN, "projects", "[projectId]", "chats", "[chatId]"];
    renderRouter();

    await expect(present({ chatId: CHAT_ID })).resolves.toEqual(QUIET);
  });

  it("shows the chat's notification once another screen is open", async () => {
    mockActiveChatId = CHAT_ID;
    mockSegments = ["(drawer)", "(tabs)", "agents"];
    renderRouter();

    await expect(present({ chatId: CHAT_ID })).resolves.toMatchObject({ shouldShowBanner: true });
  });

  it("scopes the visible terminal to the selected computer and clears it on blur", () => {
    mockSegments = ["terminal-session", "[session]"];
    mockSearchParams = { session: TERMINAL };
    const screen = () => (
      <NotificationRouter connected selectedGatewayUrl="https://app.matrix-os.com" setGateway={setGateway} />
    );
    const view = render(screen());
    expect(mockNativeTerminalView).toHaveBeenLastCalledWith({
      ownerId: "user_1", gatewayUrl: "https://app.matrix-os.com/vm/alice", session: TERMINAL,
    });

    mockSegments = ["(drawer)", "(tabs)", "settings"];
    view.rerender(screen());
    expect(mockNativeTerminalView).toHaveBeenLastCalledWith(null);
  });

  it("stays quiet for a thread whose terminal is on screen", async () => {
    mockSegments = ["terminal-session", "[session]"];
    mockSearchParams = { session: TERMINAL };
    renderRouter();

    await expect(present({ threadId: THREAD_ID })).resolves.toEqual(QUIET);
    expect(mockFetchThreadTerminalSession).toHaveBeenCalledWith(
      "clerk-token", "https://app.matrix-os.com/vm/alice", THREAD_ID, expect.any(Number),
    );
  });

  it("hands presentation back to the default when it unmounts", () => {
    const view = renderRouter();
    const ours = notifications.setNotificationHandler.mock.calls.at(-1)![0];

    view.unmount();

    expect(notifications.setNotificationHandler.mock.calls.at(-1)![0]).not.toBe(ours);
  });
});
