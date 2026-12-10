import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { Pressable, Text } from "react-native";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";

import * as mockContextMenu from "./context-menu-test-utils";
import { menuAround, menuItemLabels } from "./context-menu-test-utils";
import { ChatContextMenu } from "../components/ChatContextMenu";
import { MessageBranchActionsProvider } from "../components/chat/message-branch-actions";
import { RewindMarker } from "../components/chat/RewindMarker";
import { useChatBranching } from "../lib/queries/use-chat-branching";

// Jest resolves the iOS files, so this is the native context menu.
jest.mock("@expo/ui/swift-ui", () => mockContextMenu.swiftUiContextMenuModule());

const mockSelectChat = jest.fn();
const mockFork = jest.fn();
const mockRewind = jest.fn();
const mockUndo = jest.fn();
const mockLatest = jest.fn();
jest.mock("@/lib/queries/use-active-gateway", () => ({
  useActiveGateway: () => ({
    userId: "user_a",
    computerKey: "alice:primary",
    session: async () => ({ token: "tok", gatewayUrl: "https://app.matrix-os.com/vm/alice" }),
  }),
}));
jest.mock("@/lib/canonical-chat-session-context", () => ({ useCanonicalChatSession: () => ({ selectChat: mockSelectChat }) }));
jest.mock("@/lib/requests/chat-branching", () => ({
  forkChat: (...args: unknown[]) => mockFork(...args),
  rewindChat: (...args: unknown[]) => mockRewind(...args),
  undoRewind: (...args: unknown[]) => mockUndo(...args),
  latestRewind: (...args: unknown[]) => mockLatest(...args),
}));

notifyManager.setNotifyFunction((notify) => { act(notify); });

const rewind = {
  id: "rwd_abcdefgh12", chatId: "chat_1", throughMessageId: "msg_1", hiddenMessages: 3,
  revisionAfter: 9, status: "applied" as const, filesRestored: false,
};

function detail(ids: string[], revision = 8): CanonicalChatDetailResponse {
  return {
    record: { chat: { id: "chat_1", revision } },
    messages: ids.map((id, seq) => ({ id, seq })),
  } as unknown as CanonicalChatDetailResponse;
}

const clients: QueryClient[] = [];
function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  jest.clearAllMocks();
});

describe("M5.7 Fork and rewind on Native", () => {
  it("adds Fork from here and Rewind to here to a message's long-press menu", () => {
    const onFork = jest.fn();
    render(
      <MessageBranchActionsProvider value={() => [
        { id: "item", key: "fork", label: "Fork from here", systemImage: "arrow.triangle.branch", onSelect: onFork },
        { id: "item", key: "rewind", label: "Rewind to here", systemImage: "clock.arrow.circlepath", onSelect: jest.fn() },
      ]}>
        <ChatContextMenu chatId="chat_1" messageId="msg_1" messageText="The reconnect test is flaky on CI.">
          <Pressable testID="row"><Text>Row</Text></Pressable>
        </ChatContextMenu>
      </MessageBranchActionsProvider>,
    );
    expect(menuItemLabels(menuAround(screen.getByTestId("row")))).toEqual(["Copy text", "Share", "Copy chat ID", "Fork from here", "Rewind to here"]);
    fireEvent.press(screen.getByRole("menuitem", { name: "Fork from here" }));
    expect(onFork).toHaveBeenCalled();
  });

  it("offers Rewind only on a message with something after it, and Fork opens the new chat", async () => {
    mockLatest.mockResolvedValue(null);
    mockFork.mockResolvedValue({ record: { chat: { id: "chat_2", revision: 1 } }, parent: { chatId: "chat_1", title: "Flaky" }, copiedMessages: 2 });
    const { result } = renderHook(() => useChatBranching({ chatId: "chat_1", detail: detail(["msg_1", "msg_2"]), running: false }), { wrapper });

    expect(result.current.actionsFor("msg_1").map((action) => action.label)).toEqual(["Fork from here", "Rewind to here"]);
    expect(result.current.actionsFor("msg_2").map((action) => action.label)).toEqual(["Fork from here"]);
    expect(result.current.actionsFor("pending_local")).toEqual([]);

    act(() => result.current.actionsFor("msg_1")[0]!.onSelect());
    await waitFor(() => expect(mockSelectChat).toHaveBeenCalledWith("chat_2"));
    expect(mockFork.mock.calls[0]![3]).toMatchObject({ throughMessageId: "msg_1" });
  });

  it("rewinds against the chat's revision and shows the marker with Undo until a new message", async () => {
    mockLatest.mockResolvedValue(rewind);
    const { result, rerender } = renderHook(
      ({ ids }: { ids: string[] }) => useChatBranching({ chatId: "chat_1", detail: detail(ids), running: false }),
      { wrapper, initialProps: { ids: ["msg_1"] } },
    );
    await waitFor(() => expect(result.current.withMarker([])).toHaveLength(1));
    expect(result.current.withMarker([])[0]).toMatchObject({ text: "Rewound · 3 messages hidden", rewind });

    // A new message moves the chat past the point it went back to: the marker goes.
    rerender({ ids: ["msg_1", "msg_9"] });
    await waitFor(() => expect(result.current.withMarker([])).toHaveLength(0));
  });

  it("asks the computer to rewind through the chosen message, never restoring files", async () => {
    mockLatest.mockResolvedValue(null);
    mockRewind.mockResolvedValue({ rewind, record: { chat: { id: "chat_1", revision: 9 } } });
    const { result } = renderHook(() => useChatBranching({ chatId: "chat_1", detail: detail(["msg_1", "msg_2"]), running: false }), { wrapper });
    act(() => result.current.actionsFor("msg_1")[1]!.onSelect());
    await waitFor(() => expect(mockRewind).toHaveBeenCalled());
    expect(mockRewind.mock.calls[0]![3]).toMatchObject({ baseRevision: 8, throughMessageId: "msg_1" });
  });

  it("keeps Rewind off while a run is going", () => {
    mockLatest.mockResolvedValue(null);
    const { result } = renderHook(() => useChatBranching({ chatId: "chat_1", detail: detail(["msg_1", "msg_2"]), running: true }), { wrapper });
    expect(result.current.actionsFor("msg_1").map((action) => action.label)).toEqual(["Fork from here"]);
  });
});

describe("M5.8 Rewound, with Undo", () => {
  it("says what was hidden and undoes from the marker", () => {
    const onUndo = jest.fn();
    render(<RewindMarker rewind={rewind} onUndo={onUndo} />);
    expect(screen.getByText("Rewound · 3 messages hidden")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Undo rewind" }));
    expect(onUndo).toHaveBeenCalled();
  });

  it("drops Undo once the rewind is undone", () => {
    render(<RewindMarker rewind={{ ...rewind, status: "undone" }} onUndo={jest.fn()} />);
    expect(screen.queryByRole("button", { name: "Undo rewind" })).toBeNull();
  });
});
