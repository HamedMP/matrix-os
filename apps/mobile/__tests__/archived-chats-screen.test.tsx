import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";

import ArchivedChatsRoute from "../app/(drawer)/(tabs)/(chats)/archived";
import { chatManageMenu, ManageChatsContext, type ManageChoice } from "../components/chat-management/manage-menu";

import { chatRecord } from "./side-panel-test-utils";

const mockRouter = { back: jest.fn(), replace: jest.fn(), canGoBack: () => true };
const mockUseArchivedChats = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("@expo/ui/swift-ui", () => require("./context-menu-test-utils").swiftUiContextMenuModule());
jest.mock("@/lib/queries/use-archived-chats", () => ({ useArchivedChats: (query: string) => mockUseArchivedChats(query) }));

function archived(id: string, title: string): CanonicalChatRecord {
  const record = chatRecord({ id, title });
  return { ...record, chat: { ...record.chat, lifecycle: "archived", archivedAt: new Date().toISOString() } };
}

const list = (overrides: Record<string, unknown> = {}) => ({
  chats: [archived("chat_1", "Trip plan"), archived("chat_2", "")], hasMore: false, isPending: false, isError: false,
  isLoadingMore: false, isLoadMoreError: false, loadMore: jest.fn(async () => {}), refetch: jest.fn(async () => {}), ...overrides,
});

function open(state: ReturnType<typeof list>, choose: (id: string, choice: ManageChoice) => void = jest.fn()) {
  mockUseArchivedChats.mockReturnValue(state);
  return render(
    <ManageChatsContext value={(record) => chatManageMenu(record, false, (choice) => choose(record.chat.id, choice))}>
      <ArchivedChatsRoute />
    </ManageChatsContext>,
  );
}

const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => { jest.useFakeTimers(); jest.clearAllMocks(); });
afterEach(() => { cleanup(); jest.useRealTimers(); });

it("lists the archived chats with when each was archived, and a named button for each action", () => {
  const choose = jest.fn();
  open(list(), choose);

  expect(screen.getByLabelText("Trip plan, Archived today")).toBeTruthy();
  fireEvent.press(button("Restore Trip plan"));
  fireEvent.press(button("Delete New chat"));
  expect(choose.mock.calls).toEqual([["chat_1", "restore"], ["chat_2", "delete"]]);
});

it("searches once typing stops, and lists every chat again when the field is emptied", () => {
  open(list());
  const field = screen.getByLabelText("Search archived chats");
  fireEvent.changeText(field, "tri");
  fireEvent.changeText(field, "trip ");
  expect(mockUseArchivedChats).not.toHaveBeenCalledWith("tri");
  act(() => { jest.advanceTimersByTime(300); });
  expect(mockUseArchivedChats).toHaveBeenLastCalledWith("trip");
  expect(mockUseArchivedChats).not.toHaveBeenCalledWith("tri");

  fireEvent.changeText(field, "");
  act(() => { jest.advanceTimersByTime(0); });
  expect(mockUseArchivedChats).toHaveBeenLastCalledWith("");
});

it("tells an empty archive from a search that found nothing", () => {
  open(list({ chats: [] }));
  expect(screen.getByText("No archived chats")).toBeTruthy();

  fireEvent.changeText(screen.getByLabelText("Search archived chats"), "zebra");
  act(() => { jest.advanceTimersByTime(300); });
  expect(screen.getByText("No archived chats match your search.")).toBeTruthy();
});

it("says when the chats could not be loaded, and tries again", () => {
  const state = list({ chats: [], isError: true });
  open(state);
  expect(screen.getByText("Archived chats could not be loaded.")).toBeTruthy();
  fireEvent.press(button("Try again"));
  expect(state.refetch).toHaveBeenCalledTimes(1);
});

it("loads older ones, and offers to try again when that fails", () => {
  const state = list({ hasMore: true });
  const view = open(state);
  fireEvent.press(button("Load more chats"));
  view.unmount();
  const failed = list({ hasMore: true, isLoadMoreError: true });
  open(failed);
  fireEvent.press(button("Try again"));

  expect(state.loadMore).toHaveBeenCalledTimes(1);
  expect(failed.loadMore).toHaveBeenCalledTimes(1);
  expect(button("Restore Trip plan")).toBeTruthy();
});
