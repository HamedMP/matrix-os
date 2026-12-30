import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";

// The Chats screen as people use it, from the buttons down to the requests.
jest.mock("micromark", () => ({ micromark: jest.fn() }));
jest.mock("micromark-extension-gfm", () => ({ gfm: jest.fn(), gfmHtml: jest.fn() }));
jest.mock("@expo/ui", () => (jest.requireActual("./agent-chat-route-test-utils") as { sheetModule: () => unknown }).sheetModule());
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ getToken: async () => "clerk-token", userId: "user_1", isLoaded: true, isSignedIn: true }),
}));
// What it says, and when, is covered in computer-notice.test.tsx.
jest.mock("@/components/chat/ComputerNotice", () => ({ ComputerNotice: () => null }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useIsFocused: () => false }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 62, right: 0, bottom: 34, left: 0 }) }));
jest.mock("@/lib/use-keyboard-visible", () => ({ useKeyboardVisible: () => false }));
jest.mock("@/lib/use-session-token-warmup", () => ({ useSessionTokenWarmup: () => jest.fn() }));
jest.mock("@/lib/use-shell-navigation", () => ({ useOpenSidePanel: () => jest.fn() }));
jest.mock("@/lib/canonical-chat-session-context", () => ({
  useCanonicalChatSession: () => ({
    activeChatId: "chat_one", startDraftChat: jest.fn(), draftChatRequests: 0, bindDraftChatId: jest.fn(), selectChat: jest.fn(),
    selectionOverride: null, setSelectionOverride: jest.fn(), permissionModeOverride: null, setPermissionModeOverride: jest.fn(),
    selectedProjectId: null, streamLive: true, subscribe: () => () => {},
  }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.example.test" }));
jest.mock("@/lib/requests/computers", () => ({
  fetchActiveComputer: async () => ({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" }), fetchComputers: jest.fn(),
}));
jest.mock("@/lib/queries/use-mark-chat-read", () => ({ useMarkChatRead: jest.fn() }));
jest.mock("@/lib/queries/use-canonical-chats", () => ({ useCanonicalChats: () => ({ chats: [] }) }));
jest.mock("@/lib/queries/use-bot-chat", () => ({ useBotChat: () => ({ snapshot: null, isError: false }) }));
jest.mock("@/lib/speech/use-composer-speech", () => ({ useComposerSpeech: () => undefined }));
jest.mock("@/components/chat/NativeSourceChatRoutines", () => ({
  NativeSourceChatRoutines: ({ children }: { children: (render: () => null) => null }) => children(() => null),
}));
jest.mock("@/components/ModelPicker", () => ({ ModelPicker: () => null }));
let mockCatalog: unknown = null;
jest.mock("@/lib/queries/use-chat-provider-catalog", () => ({
  useChatProviderCatalog: () => ({ catalog: mockCatalog, isPending: false, isFetching: false }),
}));

import React from "react";
import { FlatList } from "react-native";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ActiveChatProvider } from "../components/chat/active-chat";
import { ActiveChatScreen } from "../components/chat/ActiveChatScreen";

import { chatDetail, queuedTurn, selection, steeredMessage } from "./chat-queue-fixtures";
import { mockChatGateway, refusal } from "./chat-queue-gateway";
import { catalogOf, engineInstance } from "./model-test-catalog";
import { disposeTestQueryClient } from "./query-test-cleanup";

let queryClient: QueryClient;
let gateway: ReturnType<typeof mockChatGateway>;

async function openChat(detail: CanonicalChatDetailResponse, shown: string | RegExp = "Stop") {
  gateway = mockChatGateway(detail);
  render(
    <QueryClientProvider client={queryClient}>
      <ActiveChatProvider><ActiveChatScreen /></ActiveChatProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: shown });
}

const input = () => screen.getByLabelText("Message Matrix");
const press = (name: string | RegExp) => act(async () => { fireEvent.press(screen.getByRole("button", { name })); });
/** As on a busy phone, which handles the last keys and the tap before it draws again. */
const typeAndPress = async (field: Parameters<typeof fireEvent.changeText>[0], text: string, name: string) => {
  fireEvent.changeText(field, text.slice(0, 6));
  await act(async () => { fireEvent.changeText(field, text); fireEvent.press(screen.getByRole("button", { name })); });
};
const words = (text: string) => ({ parts: [{ type: "text", text }] });
const rows = () => screen.queryAllByRole("button", { name: /^Queued message/ }).map((row) => row.props.accessibilityLabel as string);

beforeEach(() => {
  mockCatalog = catalogOf(engineInstance(selection.instanceId, "codex", "Codex", [[selection.model, "Sol"]]));
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  cleanup();
  await disposeTestQueryClient(queryClient);
  jest.restoreAllMocks();
});

it("queues a message during a run, whole, and lists it above the composer", async () => {
  await openChat(chatDetail());
  const turn = queuedTurn("two", 1, "And a hotel");
  gateway.on("POST", "/queued-turns", () => {
    gateway.detail = chatDetail({ revision: 8, queuedTurns: [turn] });
    return { status: 201, body: { queuedTurn: turn, queueDepth: 1 } };
  });

  await typeAndPress(input(), "And a hotel", "Send message");

  await waitFor(() => expect(rows()).toEqual(["Queued message 1 of 1, And a hotel"]));
  expect(input().props.value).toBe("");
  expect(gateway.sent).toMatchObject([{ path: "/queued-turns", body: words("And a hotel") }]);
});

it("sends a message whole when nothing runs", async () => {
  await openChat(chatDetail({ status: "completed", queuedTurns: [queuedTurn("one", 1, "Find a hotel")] }), /^Queued message/);
  gateway.on("POST", "/turns", refusal("invalid_request", false));

  await typeAndPress(input(), "And a hotel", "Send message");

  await waitFor(() => expect(gateway.sent[0]).toMatchObject({ path: "/turns", body: words("And a hotel") }));
  expect(input().props.value).toBe("");
});

it("puts a message into the run with Steer now, and shows it in the chat", async () => {
  const scrollToOffset = jest.spyOn(FlatList.prototype, "scrollToOffset").mockImplementation(() => {});
  await openChat(chatDetail());
  gateway.on("POST", "/runs/run_one/steer", () => {
    const message = steeredMessage("Only trains");
    gateway.detail = chatDetail({ revision: 8, steered: [message] });
    return { body: { runId: "run_one", turnId: "cturn_one", message, steering: "accepted" } };
  });

  await typeAndPress(input(), "Only trains", "Steer now");

  await waitFor(() => expect(input().props.value).toBe(""));
  expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
  expect(gateway.sent).toMatchObject([
    { path: "/runs/run_one/steer", body: { expectedTurnId: "cturn_one", ...words("Only trains") } },
  ]);
  expect(rows()).toEqual([]);
});

it("offers no Steer anywhere for an agent that takes nothing during a run", async () => {
  await openChat(chatDetail({ steering: "none", queuedTurns: [queuedTurn("one", 1, "Find a hotel")] }));

  expect(screen.queryByText("Sends when the agent finishes")).toBeNull();
  fireEvent.changeText(input(), "Only trains");
  expect(screen.getByText("Sends when the agent finishes")).toBeTruthy();
  await press(/^Queued message 1/);

  expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Steer/ })).toBeNull();
});

it("edits a queued message in the composer, with the draft back afterwards", async () => {
  await openChat(chatDetail({ queuedTurns: [queuedTurn("one", 1, "Find a hotel")] }));
  fireEvent.changeText(input(), "Unsent");
  await press(/^Queued message 1/);
  await press("Edit");

  const edited = screen.getByLabelText("Queued message");
  expect(edited.props).toMatchObject({ value: "Find a hotel", autoFocus: true });
  const saved = queuedTurn("one", 1, "Find a hostel");
  gateway.on("PATCH", "/queued-turns/qturn_one", () => {
    gateway.detail = chatDetail({ revision: 8, queuedTurns: [saved] });
    return { body: { queuedTurn: saved } };
  });
  await typeAndPress(edited, "Find a hostel", "Save");

  await waitFor(() => expect(input().props.value).toBe("Unsent"));
  expect(gateway.sent).toMatchObject([{ body: words("Find a hostel") }]);
  expect(rows()).toEqual(["Queued message 1 of 1, Find a hostel"]);
});
