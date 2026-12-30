import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { AccessibilityInfo, Text } from "react-native";

import { ArchivedChatsScreen } from "@/components/chat-management/ArchivedChatsScreen";
import { ManageChatsProvider } from "@/components/chat-management/ManageChatsProvider";
import { WORKING_NOTE } from "@/components/chat-management/manage-menu";
import { SidePanelChatRow } from "@/components/shell/SidePanelRows";
import { ToastHost } from "@/components/ui/Toast";
import { CanonicalChatSessionProvider, useCanonicalChatSession } from "@/lib/canonical-chat-session-context";
import { useArchivedChats } from "@/lib/queries/use-archived-chats";
import { useCanonicalChatPages } from "@/lib/queries/use-canonical-chats";
import { dismissToast, showToast } from "@/lib/toast";

import { chatComputer } from "./chat-computer-test-utils";
import { menuAround, menuItem, menuItemLabels } from "./context-menu-test-utils";
import { disposeTestQueryClient } from "./query-test-cleanup";

const mockRouter = { back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };
let mockSegments: string[] = [];
let mockUserId: string | null = "user_a";

jest.mock("@expo/ui/swift-ui", () => require("./context-menu-test-utils").swiftUiContextMenuModule());
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useSegments: () => mockSegments }));
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({
    isLoaded: true, isSignedIn: mockUserId !== null, userId: mockUserId, getToken: async () => mockUserId && "session-token",
  }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests/computers", () => ({
  fetchActiveComputer: async () => ({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" }),
}));
// The session opens the chat event stream; nothing here needs it.
jest.mock("@/lib/canonical-chat-events", () => ({
  createCanonicalChatEventSource: () => ({ subscribe: () => () => {}, subscribeLive: () => () => {}, connect: () => {}, disconnect: () => {} }),
}));
jest.mock("@/lib/canonical-chat-cache-sync", () => ({
  createCanonicalChatCacheSync: () => ({ handle: () => {}, setActiveChat: () => {}, dispose: () => {} }),
}));

notifyManager.setNotifyFunction((notify) => { act(notify); });

const CHATS_TAB = ["(drawer)", "(tabs)", "(chats)"];
const PROJECT_CHAT = [...CHATS_TAB, "projects", "[projectId]", "chats", "[chatId]"];

let client: QueryClient;
let server: ReturnType<typeof chatComputer>;

/** The chat list, the archived list and the open chat, as the shell holds them. */
function Shell() {
  const { activeChatId, selectChat, draftChatRequests } = useCanonicalChatSession();
  const { chats } = useCanonicalChatPages();
  const archived = useArchivedChats("");
  return (
    <>
      <Text testID="open-chat">{`${activeChatId ?? "new chat"}, keyboard asked ${draftChatRequests} times`}</Text>
      {chats.map((record) => <SidePanelChatRow key={record.chat.id} record={record} onSelect={selectChat} />)}
      <ArchivedChatsScreen
        state="ready" chats={archived.chats} searchText="" onChangeSearchText={() => {}} query="" hasMore={false} loadingMore={false}
        loadMoreFailed={false} refreshing={false} onRefresh={() => {}} onRetry={() => {}} onLoadMore={() => {}} onBack={() => {}}
      />
    </>
  );
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(AccessibilityInfo, "isScreenReaderEnabled").mockResolvedValue(false);
  mockRouter.canGoBack.mockReturnValue(true);
  for (const mock of [mockRouter.back, mockRouter.replace]) mock.mockClear();
  mockSegments = CHATS_TAB;
  mockUserId = "user_a";
  server = chatComputer();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  // Ends the toast on screen, so the next test starts without one.
  act(() => {
    const last = showToast("");
    if (last !== null) dismissToast(last);
  });
  cleanup();
  await disposeTestQueryClient(client);
});

/** The app: notes are drawn at its root, over the shell and over the sign-in screen alike. */
const app = (shell = true) => (
  <QueryClientProvider client={client}>
    <CanonicalChatSessionProvider>
      {shell ? <ManageChatsProvider><Shell /></ManageChatsProvider> : <Text>Sign in</Text>}
      <ToastHost />
    </CanonicalChatSessionProvider>
  </QueryClientProvider>
);

async function openShell() {
  render(app());
  await screen.findByTestId("side-panel-chat-chat_b");
}

const row = (id: string) => screen.getByTestId(`side-panel-chat-${id}`);
const shows = (id: string) => screen.queryByTestId(`side-panel-chat-${id}`) !== null;
const choose = (id: string, label: string) => fireEvent.press(menuItem(row(id), label));
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));
const openChat = () => screen.getByTestId("open-chat").props.children as string;
const DELETE_TITLE = "Delete this chat forever?";

describe("a chat's menu", () => {
  it("offers Desktop's actions in Desktop's order, Copy chat ID among them", async () => {
    await openShell();

    expect(menuItemLabels(menuAround(row("chat_b")))).toEqual([
      "Pin", "Rename", "Mark as unread", "Archive", "Copy chat ID", "Delete",
    ]);
  });

  it("offers neither Archive nor Delete while the chat works, and says why", async () => {
    server.chats = server.chats.map((record) => record.chat.id === "chat_b"
      ? { ...record, activeRun: { runId: "run_1", turnId: "cturn_1", status: "running" } } : record);
    await openShell();

    const menu = within(menuAround(row("chat_b")));
    expect(menu.getByRole("menuitem", { name: "Archive", disabled: true })).toBeTruthy();
    expect(menu.getByRole("menuitem", { name: "Delete", disabled: true })).toBeTruthy();
    expect(menu.getByRole("menuitem", { name: "Rename", disabled: false })).toBeTruthy();
    expect(menu.getByText(WORKING_NOTE)).toBeTruthy();
    // A screen reader is not offered them on the row either.
    expect(row("chat_b").props.accessibilityActions.map(({ name }: { name: string }) => name)).toEqual(["pin", "rename", "read", "copy-chat-id"]);
  });

  it("does the same from a screen reader's actions on the row", async () => {
    await openShell();
    fireEvent(row("chat_b"), "accessibilityAction", { nativeEvent: { actionName: "archive" } });

    await waitFor(() => expect(shows("chat_b")).toBe(false));
    expect(server.changes).toEqual(["PATCH lifecycle chat_b"]);
  });

  it("changes a chat once for two quick taps", async () => {
    await openShell();
    const pin = menuItem(row("chat_b"), "Pin");
    fireEvent.press(pin);
    fireEvent.press(pin);

    await waitFor(() => expect(menuItemLabels(menuAround(row("chat_b")))[0]).toBe("Unpin"));
    expect(server.changes).toHaveLength(1);
  });
});

describe("archiving", () => {
  it("moves the chat to the archived ones, and Undo brings it back", async () => {
    await openShell();
    choose("chat_b", "Archive");

    await screen.findByText("Archived chat_b");
    expect(shows("chat_b")).toBe(false);
    await screen.findByTestId("archived-chat-chat_b");

    press("Undo");
    await waitFor(() => expect(shows("chat_b")).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("archived-chat-chat_b")).toBeNull());
    expect(server.chats.find(({ chat }) => chat.id === "chat_b")?.chat.lifecycle).toBe("active");
  });

  it("puts the chat back and says so when the server cannot do it", async () => {
    await openShell();
    server.refuse = { status: 503 };
    choose("chat_b", "Archive");

    await screen.findByText(/could not be archived/i);
    expect(shows("chat_b")).toBe(true);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("leaves the open chat for a new one, keyboard down, and Undo opens it again", async () => {
    await openShell();
    fireEvent.press(row("chat_b"));
    choose("chat_b", "Archive");

    await waitFor(() => expect(openChat()).toBe("new chat, keyboard asked 0 times"));
    await screen.findByText("Archived chat_b");
    press("Undo");
    await waitFor(() => expect(openChat()).toBe("chat_b, keyboard asked 0 times"));
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it("does not take the person away from a chat opened since", async () => {
    await openShell();
    fireEvent.press(row("chat_b"));
    choose("chat_b", "Archive");
    await screen.findByText("Archived chat_b");
    fireEvent.press(row("chat_a"));
    press("Undo");

    await waitFor(() => expect(shows("chat_b")).toBe(true));
    expect(openChat()).toBe("chat_a, keyboard asked 0 times");
  });

  it("goes back to the project from a chat opened there", async () => {
    mockSegments = PROJECT_CHAT;
    await openShell();
    fireEvent.press(row("chat_b"));
    choose("chat_b", "Archive");

    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
  });

  it("keeps Undo longer for someone who listens to the screen", async () => {
    jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockResolvedValue(true);
    await openShell();
    jest.useFakeTimers();
    try {
      choose("chat_b", "Archive");
      await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy());
      act(() => jest.advanceTimersByTime(20_000));
      expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("renaming", () => {
  const field = () => screen.getByLabelText("Chat name");

  it("starts from the chat's name and saves the new one", async () => {
    await openShell();
    choose("chat_b", "Rename");
    expect(field().props.value).toBe("chat_b");
    fireEvent.changeText(field(), "  Trip plan ");
    press("Save");

    await screen.findByText("Chat renamed");
    expect(within(row("chat_b")).getByText("Trip plan")).toBeTruthy();
    expect(server.chats.find(({ chat }) => chat.id === "chat_b")?.chat.title).toBe("Trip plan");
  });

  it("asks for a name instead of sending an empty one, and sends nothing for the same one", async () => {
    await openShell();
    choose("chat_b", "Rename");
    fireEvent.changeText(field(), "   ");
    press("Save");
    expect(screen.getByText("Enter a name.")).toBeTruthy();

    fireEvent.changeText(field(), "chat_b");
    press("Save");
    expect(server.changes).toEqual([]);
  });

  it("shows the name given on another device before it is replaced", async () => {
    await openShell();
    choose("chat_b", "Rename");
    fireEvent.changeText(field(), "Mine");
    server.chats = server.chats.map((record) => record.chat.id === "chat_b"
      ? { ...record, chat: { ...record.chat, title: "Theirs", titleVersion: 2, revision: 2 } } : record);
    press("Save");

    await screen.findByText("This chat is now called “Theirs”. Save again to use your name.");
    expect(field().props.value).toBe("Mine");
    expect(server.chats.find(({ chat }) => chat.id === "chat_b")?.chat.title).toBe("Theirs");
    press("Save");
    await screen.findByText("Chat renamed");
    expect(server.chats.find(({ chat }) => chat.id === "chat_b")?.chat.title).toBe("Mine");
  });

  it("keeps the typed name when there is no connection", async () => {
    await openShell();
    server.refuse = { status: 0 };
    choose("chat_b", "Rename");
    fireEvent.changeText(field(), "Trip plan");
    press("Save");

    await screen.findByRole("alert");
    expect(field().props.value).toBe("Trip plan");
    server.refuse = null;
    press("Save");
    await screen.findByText("Chat renamed");
  });
});

describe("deleting", () => {
  it("asks first, says it cannot be undone, and does nothing when cancelled", async () => {
    await openShell();
    choose("chat_b", "Delete");

    expect(screen.getByText(DELETE_TITLE)).toBeTruthy();
    expect(screen.getByText(/can’t be undone/)).toBeTruthy();
    press("Cancel");
    expect(server.changes).toEqual([]);
    expect(shows("chat_b")).toBe(true);
  });

  it("deletes the open chat and leaves it", async () => {
    await openShell();
    fireEvent.press(row("chat_b"));
    choose("chat_b", "Delete");
    press("Delete forever");

    await screen.findByText("Chat deleted");
    expect(shows("chat_b")).toBe(false);
    expect(openChat()).toBe("new chat, keyboard asked 0 times");
    expect(server.chats.map(({ chat }) => chat.id)).toEqual(["chat_c", "chat_a"]);
  });

  it("says so in the dialog when it fails, and can be tried again there", async () => {
    await openShell();
    server.refuse = { status: 503 };
    choose("chat_b", "Delete");
    press("Delete forever");

    await screen.findByRole("alert");
    expect(shows("chat_b")).toBe(true);
    server.refuse = null;
    press("Delete forever");
    await screen.findByText("Chat deleted");
  });
});

describe("an agent's chat that is listed all the same", () => {
  beforeEach(() => { server.agents = { chat_b: "bot_custom01" }; });

  it("is not archived, and the person is told why", async () => {
    await openShell();
    choose("chat_b", "Archive");

    await screen.findByText("This chat belongs to an agent, so it can’t be archived.");
    expect(shows("chat_b")).toBe(true);
    expect(server.changes).toEqual([]);
  });

  it("is not deleted, and is not offered for deletion again", async () => {
    await openShell();
    choose("chat_b", "Delete");
    press("Delete forever");

    await screen.findByText("This chat belongs to an agent, so it can’t be deleted.");
    expect(screen.queryByRole("button", { name: "Delete forever" })).toBeNull();
    expect(shows("chat_b")).toBe(true);
    expect(server.changes).toEqual([]);
  });
});

describe("after the account has left the screen", () => {
  const elsewhere = [
    ["signing out", null, false],
    ["signing in as someone else", "user_b", true],
  ] as const;
  const leaveFor = (userId: string | null, shell: boolean) => {
    mockUserId = userId;
    screen.rerender(app(shell));
  };
  /** Holds changes at the server until the function it returns is called. */
  const holdChanges = () => {
    let release = () => {};
    server.gate = new Promise((resolve) => { release = resolve; });
    return async () => act(async () => {
      release();
      // The answer, the lists that take it in, and what the person would be told.
      for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    });
  };
  const nothingOf = (title: RegExp) => {
    expect(screen.queryByTestId("toast")).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByText(title)).toBeNull();
  };

  it.each(elsewhere)("says nothing of a chat archived before %s", async (_how, userId, shell) => {
    await openShell();
    const release = holdChanges();
    choose("chat_b", "Archive");
    await waitFor(() => expect(server.changes).toEqual(["PATCH lifecycle chat_b"]));
    // The next account has chats of its own.
    server.chats = server.chats.map((record) => ({ ...record, chat: { ...record.chat, title: "Another account’s chat" } }));
    leaveFor(userId, shell);
    await release();

    expect(server.chats.find(({ chat }) => chat.id === "chat_b")?.chat.lifecycle).toBe("archived");
    nothingOf(/chat_b/);
  });

  it.each(elsewhere)("takes the note and its Undo away on %s", async (_how, userId, shell) => {
    await openShell();
    choose("chat_b", "Archive");
    await screen.findByText("Archived chat_b");
    leaveFor(userId, shell);

    nothingOf(/Archived chat_b/);
  });

  it("closes the dialog, and a late answer does not open it again", async () => {
    await openShell();
    choose("chat_b", "Rename");
    fireEvent.changeText(screen.getByLabelText("Chat name"), "Mine");
    const release = holdChanges();
    press("Save");
    await waitFor(() => expect(server.changes).toEqual(["PATCH title chat_b"]));
    server.refuse = { status: 409, code: "chat_conflict" };
    server.chats = server.chats.map((record) => record.chat.id === "chat_b"
      ? { ...record, chat: { ...record.chat, title: "Theirs", titleVersion: 2, revision: 2 } } : record);
    leaveFor("user_b", true);
    expect(screen.queryByLabelText("Chat name")).toBeNull();
    await release();

    expect(screen.queryByLabelText("Chat name")).toBeNull();
    expect(screen.queryByText(/Save again to use your name/)).toBeNull();
  });
});

describe("an archived chat", () => {
  async function archived() {
    server.chats = server.chats.map((record) => record.chat.id === "chat_a"
      ? { ...record, chat: { ...record.chat, lifecycle: "archived", archivedAt: "2026-10-09T09:00:00.000Z" } } : record);
    await openShell();
    return screen.findByTestId("archived-chat-chat_a");
  }

  it("can be restored or deleted, and nothing else", async () => {
    const found = await archived();
    const menu = within(found).getByTestId("context-menu");

    expect(menuItemLabels(menu)).toEqual(["Restore", "Copy chat ID", "Delete"]);
    press("Restore chat_a");
    await screen.findByText("Restored chat_a");
    expect(shows("chat_a")).toBe(true);
    expect(screen.queryByTestId("archived-chat-chat_a")).toBeNull();
  });

  it("is not deleted when it was restored on another device meanwhile", async () => {
    await archived();
    press("Delete chat_a");
    server.refuse = { status: 409, code: "chat_revision_conflict" };
    server.chats = server.chats.map((record) => record.chat.id === "chat_a"
      ? { ...record, chat: { ...record.chat, lifecycle: "active", revision: 5 } } : record);
    press("Delete forever");

    await screen.findByText("This chat was restored on another device, so it was not deleted.");
    expect(server.chats).toHaveLength(3);
  });
});
